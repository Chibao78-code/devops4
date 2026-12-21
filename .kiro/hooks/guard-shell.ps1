# Guard for a Kiro PreToolUse hook on shell tools. Generic version from agent-kit.
# Kiro sends the tool call as JSON on STDIN.
#   exit 2 = block the command; STDERR is sent back to the agent
#   exit 0 = allow (Kiro may still ask the user for approval)
# Fails closed: if the payload or the config cannot be read, the command is blocked.
# The whole payload is scanned because the JSON field that holds the command is not documented.
# Project-specific rules live in guard-config.json next to this file (see agent-kit/README.md).
# Keep this file ASCII-only: Windows PowerShell 5.1 reads files without a BOM as ANSI.

param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'guard-config.json')
)

$ErrorActionPreference = 'Stop'

function Block([string]$reason) {
    [Console]::Error.WriteLine("BLOCKED by the guard hook: $reason.")
    [Console]::Error.WriteLine('This command is not allowed for the agent (see the "Never" list in AGENTS.md).')
    [Console]::Error.WriteLine('Do not retry it with a different spelling, alias or script. Show the exact command to the user, explain why it is needed, and let the user decide whether to run it themselves.')
    exit 2
}

try {
    $payload = [Console]::In.ReadToEnd()
} catch {
    Block 'could not read the tool call'
}
if ([string]::IsNullOrWhiteSpace($payload)) {
    Block 'empty tool call payload'
}
# JSON escapes backslashes in Windows paths. A collapsed copy makes path rules easier to match.
$flat = $payload.Replace('\\', '\')

# Decoded copy: every string value inside tool_input, so quoted paths such as "C:\...\git.exe" are matched as typed.
# The raw payload is still scanned too, so a payload that is not valid JSON is never allowed by mistake.
$decoded = ''
try {
    $parsed = $payload | ConvertFrom-Json
    $found = New-Object System.Collections.Generic.List[string]
    $stack = New-Object System.Collections.Stack
    $stack.Push($parsed.tool_input)
    while ($stack.Count -gt 0) {
        $node = $stack.Pop()
        if ($null -eq $node) { continue }
        if ($node -is [string]) { $found.Add($node); continue }
        if ($node -is [System.Collections.IEnumerable]) { foreach ($item in $node) { $stack.Push($item) }; continue }
        foreach ($prop in $node.PSObject.Properties) { $stack.Push($prop.Value) }
    }
    $decoded = $found -join "`n"
} catch {
    $decoded = ''
}

$writeVerbs = '(apply|create|delete|patch|replace|edit|scale|label|annotate|set|install|upgrade|uninstall|rollback)'

# A git invocation: bare `git`, a variable like `$git`, or a full path to git.exe (quoted or not; in the raw
# JSON payload the quote is escaped as \"), followed by optional global options such as `-C <dir>`.
$gitCmd = '\bgit(?:\.exe)?(?:\\?["''])?(?:\s+(?:-C|-c|--git-dir|--work-tree)(?:\s+|=)(?:"[^"]*"|''[^'']*''|\S+)|\s+--?[a-zA-Z][\w-]*)*\s+'

# Generic rules: description => regex (case-insensitive).
$rules = [ordered]@{
    'recursive delete (rm -rf)'                      = '(?<![-\w])rm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-r\s+-f|-f\s+-r|--recursive)'
    'recursive delete (PowerShell or cmd)'           = '(?<![-\w])(Remove-Item|rm|ri|del|erase|rmdir|rd)\b[^\r\n]*\s(-Recurse|-r|/s)\b'
    'changing the guard configuration'               = '\.kiro[\\/]+(hooks|settings)|permissions\.ya?ml|guard-config\.json'
    'reading credential files or the environment'    = '\.aws[\\/]+credentials|\.azure[\\/]|\.config[\\/]+gcloud|[\\/]\.ssh[\\/]+id_|\.docker[\\/]+config\.json|\bprintenv\b|Get-ChildItem\s+env:|\bgci\s+env:|\bdir\s+env:'
    'printing an access token'                       = '\bgh\s+auth\s+token\b(?![^\r\n]*\|)|\bgcloud\s+auth\s+print-access-token\b(?![^\r\n]*\|)|\baz\s+account\s+get-access-token\b(?![^\r\n]*\|)'
    'git force push, remote delete or history rewrite' = ($gitCmd + 'push\b[^\r\n]*(\s(-f|--force\S*|--mirror|--delete)\b|\s\+\S)|' + $gitCmd + '(filter-branch|filter-repo)\b')
    'git push straight to main or master'            = ($gitCmd + 'push\b[^\r\n]*[\s:](main|master)(?=[\s"''\\]|$)')
    'discarding local git changes'                   = ($gitCmd + 'reset\b[^\r\n]*--hard|' + $gitCmd + 'clean\s+-[a-z]*f|' + $gitCmd + '(checkout|restore)\b[^\r\n]*\s\.(?=[\s"''\\]|$)|' + $gitCmd + 'stash\s+(drop|clear)\b|' + $gitCmd + 'branch\s+-D\b')
    'merging PRs or changing GitHub settings'        = '\bgh\s+pr\s+merge\b|\bgh\s+repo\s+(delete|archive|edit|rename)\b|\bgh\s+(secret|variable)\s+(set|delete|remove)\b|\bgh\s+api\b[^\r\n]*(-X|--method)\s*(DELETE|PUT|PATCH)\b|\bgh\s+release\s+delete\b'
    'publishing a package'                           = '\b(npm|pnpm)\s+publish\b|\byarn\s+(npm\s+)?publish\b|\btwine\s+upload\b|\bcargo\s+publish\b|\bgem\s+push\b|\bdotnet\s+nuget\s+push\b'
    'terraform or tofu apply, destroy or state change' = '\b(terraform|tofu)\b[^\r\n]*\s(apply|destroy|import|taint|untaint|force-unlock)\b|\b(terraform|tofu)\b[^\r\n]*\sstate\s+(rm|mv|push|replace-provider)\b'
    'destructive or costly AWS call'                 = '\baws\s+[^\r\n]*\b(delete-[a-z-]+|terminate-[a-z-]+|deregister-[a-z-]+|revoke-[a-z-]+|create-access-key|create-login-profile|put-bucket-policy|put-bucket-acl|run-instances|create-cluster|create-nodegroup|create-nat-gateway|allocate-address)\b|\baws\s+s3\s+(rm|rb)\b|\baws\s+s3\s+sync\b[^\r\n]*--delete'
    'destructive Azure or Google Cloud call'         = '\baz\s+[^\r\n]*\s(delete|purge)\b|\bgcloud\s+[^\r\n]*\sdelete\b'
    'destructive Kubernetes command'                 = '\bkubectl\b[^\r\n]*\bdelete\s+(ns|namespaces?|pvc|persistentvolumeclaims?|pv|persistentvolumes?|crds?|customresourcedefinitions?|nodes?)\b|\bkubectl\b[^\r\n]*\bdelete\b[^\r\n]*--all\b|\bkubectl\b[^\r\n]*\b(drain|cordon)\b'
    'destructive database command'                   = '\b(psql|mysql|sqlite3|sqlcmd|mongosh|mongo)\b[^\r\n]*(drop\s+(database|schema|table)|truncate\s+table|dropDatabase\s*\()|\bprisma\s+migrate\s+reset\b|\b(rails|rake)\s+db:(drop|reset)\b|\bmanage\.py\s+flush\b'
    'Docker command that deletes data'               = '\bdocker\s+(system|volume|image|container|builder|network)\s+prune\b|\bdocker\s+volume\s+rm\b|\bdocker[\s-]compose\b[^\r\n]*\bdown\b[^\r\n]*\s(-v|--volumes)\b'
    'remote script piped into a shell'               = '\b(curl|wget)\b[^\r\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b|\b(irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b[^\r\n|]*\|\s*(iex|Invoke-Expression)\b'
    'system or disk level command'                   = '\b(mkfs\S*|fdisk|diskpart|Format-Volume|Clear-Disk|Initialize-Disk|Restart-Computer|Stop-Computer|Set-ExecutionPolicy)\b|\bdd\s+if=|\bwsl(\.exe)?\s+--unregister\b|\breg\s+delete\b|\bchmod\s+-R\s+777\b|\bsudo\s+rm\b'
}

# Project-specific rules from guard-config.json. The file is optional.
if (Test-Path -LiteralPath $ConfigPath) {
    try {
        $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    } catch {
        Block 'guard-config.json is not valid JSON'
    }

    foreach ($p in @($config.protectedPaths)) {
        if (-not [string]::IsNullOrWhiteSpace($p)) {
            # Literal match; accept both \ and / as separators.
            $rules["protected path '$p'"] = ([regex]::Escape($p) -replace '\\\\|/', '[\\/]')
        }
    }

    foreach ($ctx in @($config.productionKubeContexts)) {
        if (-not [string]::IsNullOrWhiteSpace($ctx)) {
            $escaped = [regex]::Escape($ctx)
            $rules["changing production cluster '$ctx' outside GitOps"] = "\b(kubectl|helm)\b(?=[^\r\n]*$escaped)[^\r\n]*\b$writeVerbs\b"
        }
    }

    foreach ($item in @($config.blockedCommands)) {
        if ($null -eq $item) { continue }
        if ([string]::IsNullOrWhiteSpace($item.name) -or [string]::IsNullOrWhiteSpace($item.pattern)) {
            Block 'guard-config.json has a blockedCommands entry without name or pattern'
        }
        try {
            $null = [regex]::new([string]$item.pattern)
        } catch {
            Block "guard-config.json has an invalid regex in blockedCommands '$($item.name)'"
        }
        $rules["project rule '$($item.name)'"] = [string]$item.pattern
    }
}

try {
    foreach ($name in $rules.Keys) {
        $rx = $rules[$name]
        if ($payload -match $rx -or $flat -match $rx -or ($decoded -ne '' -and $decoded -match $rx)) {
            Block $name
        }
    }
} catch {
    Block 'the guard could not check this command'
}

exit 0
