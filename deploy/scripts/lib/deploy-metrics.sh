# shellcheck shell=sh
# DORA metrics of staging (plan 13.1, dashboard flashmart-dora). deploy-staging.sh embeds this file in
# the script it runs on the staging host, after every service is ready. node_exporter reads the file
# with its textfile collector (deploy/compose/hosts/staging.yaml), so Prometheus scrapes it with job
# node: no Pushgateway, nothing to reach from the owner's machine, and the counters survive restarts
# of Prometheus and of the host (the file is on the EBS volume). POSIX sh: the host runs it with sh.
#
#   write_deploy_metrics DIR KIND TAG COMMIT COMMIT_TIMESTAMP DEPLOY_TIMESTAMP
#     KIND              deploy or rollback (rollback-staging.sh)
#     COMMIT            commit of the image (full SHA when the owner's clone knows it)
#     COMMIT_TIMESTAMP  Unix seconds of that commit, empty when unknown (no lead time then)
#     DEPLOY_TIMESTAMP  Unix seconds when the deploy finished
#
# Exposition written to DIR/flashmart_deploy.prom (atomically, through a temporary file):
#   flashmart_deploys_total{kind}                     deploys and rollbacks so far (counter)
#   flashmart_deploy_info{kind,tag,commit}            1 for the last one
#   flashmart_deploy_timestamp_seconds                when the last one finished
#   flashmart_deploy_commit_timestamp_seconds         commit time of the last one (when known)
#   flashmart_deploy_lead_time_seconds_sum, _count    commit -> deploy of every deploy (rollbacks not)

# deploy_metric_value FILE SERIES: the value of SERIES in FILE, empty when absent.
deploy_metric_value() {
  [ -f "$1" ] || return 0
  awk -v series="$2" '$1 == series { print $2; exit }' "$1"
}

write_deploy_metrics() {
  dm_dir=$1
  dm_kind=$2
  dm_tag=$3
  dm_commit=$4
  dm_commit_ts=$5
  dm_now=$6
  dm_file="$dm_dir/flashmart_deploy.prom"
  case "$dm_kind" in
    deploy | rollback) ;;
    *)
      echo "write_deploy_metrics: kind must be deploy or rollback" >&2
      return 1
      ;;
  esac

  dm_deploys=$(deploy_metric_value "$dm_file" 'flashmart_deploys_total{kind="deploy"}')
  dm_rollbacks=$(deploy_metric_value "$dm_file" 'flashmart_deploys_total{kind="rollback"}')
  dm_lead_sum=$(deploy_metric_value "$dm_file" 'flashmart_deploy_lead_time_seconds_sum')
  dm_lead_count=$(deploy_metric_value "$dm_file" 'flashmart_deploy_lead_time_seconds_count')
  dm_deploys=${dm_deploys:-0}
  dm_rollbacks=${dm_rollbacks:-0}
  dm_lead_sum=${dm_lead_sum:-0}
  dm_lead_count=${dm_lead_count:-0}

  if [ "$dm_kind" = rollback ]; then
    dm_rollbacks=$((dm_rollbacks + 1))
  else
    dm_deploys=$((dm_deploys + 1))
    if [ -n "$dm_commit_ts" ]; then
      dm_lead_sum=$((dm_lead_sum + dm_now - dm_commit_ts))
      dm_lead_count=$((dm_lead_count + 1))
    fi
  fi

  mkdir -p "$dm_dir"
  dm_tmp="$dm_file.tmp"
  {
    echo '# HELP flashmart_deploys_total Deploys of staging by deploy-staging.sh, by kind (deploy, rollback).'
    echo '# TYPE flashmart_deploys_total counter'
    echo "flashmart_deploys_total{kind=\"deploy\"} $dm_deploys"
    echo "flashmart_deploys_total{kind=\"rollback\"} $dm_rollbacks"
    echo '# HELP flashmart_deploy_info Always 1. The image tag and commit of the last deploy or rollback.'
    echo '# TYPE flashmart_deploy_info gauge'
    echo "flashmart_deploy_info{kind=\"$dm_kind\",tag=\"$dm_tag\",commit=\"$dm_commit\"} 1"
    echo '# HELP flashmart_deploy_timestamp_seconds When the last deploy or rollback finished (Unix seconds).'
    echo '# TYPE flashmart_deploy_timestamp_seconds gauge'
    echo "flashmart_deploy_timestamp_seconds $dm_now"
    if [ -n "$dm_commit_ts" ]; then
      echo '# HELP flashmart_deploy_commit_timestamp_seconds Commit time of the image deployed last (Unix seconds).'
      echo '# TYPE flashmart_deploy_commit_timestamp_seconds gauge'
      echo "flashmart_deploy_commit_timestamp_seconds $dm_commit_ts"
    fi
    echo '# HELP flashmart_deploy_lead_time_seconds Commit to deploy finished, of every deploy (rollbacks excluded).'
    echo '# TYPE flashmart_deploy_lead_time_seconds summary'
    echo "flashmart_deploy_lead_time_seconds_sum $dm_lead_sum"
    echo "flashmart_deploy_lead_time_seconds_count $dm_lead_count"
  } >"$dm_tmp"
  chmod 0644 "$dm_tmp"
  mv "$dm_tmp" "$dm_file"
}
