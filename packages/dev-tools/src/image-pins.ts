// Finds container image references in the repo and reports the ones that are not pinned to a version.
// Plan S0-08: no image may use `latest`; every image is pinned to a specific version.

export interface ImageRef {
  file: string;
  line: number;
  ref: string;
}

export interface PinProblem extends ImageRef {
  reason: string;
}

const YAML_IMAGE_PATTERNS = [
  // Compose services and GitHub Actions `services:` / `container:` blocks.
  /^\s*-?\s*image:\s*["']?([^"'\s#]+)/,
  // GitHub Actions short form: `container: node:26`.
  /^\s*container:\s*["']?([^"'\s#{]+)/,
  // GitHub Actions Docker steps: `uses: docker://image:tag`.
  /^\s*-?\s*uses:\s*["']?docker:\/\/([^"'\s#]+)/,
  // An image in a variable named *_IMAGE, for a `docker run` in a workflow step: `K6_IMAGE: k6:2.4.0`.
  /^\s*[A-Z][A-Z0-9_]*_IMAGE:\s*["']?([^"'\s#]+)/,
];

/** Image references in a Compose file or a GitHub Actions workflow. */
export function findYamlImageRefs(file: string, text: string): ImageRef[] {
  const refs: ImageRef[] = [];
  text.split(/\r?\n/).forEach((content, index) => {
    for (const pattern of YAML_IMAGE_PATTERNS) {
      const match = pattern.exec(content);
      if (match?.[1]) {
        refs.push({ file, line: index + 1, ref: match[1] });
        break;
      }
    }
  });
  return refs;
}

/** Base images in a Dockerfile. Skips `scratch` and earlier build stages, expands ARG defaults. */
export function findDockerfileImageRefs(file: string, text: string): ImageRef[] {
  const refs: ImageRef[] = [];
  const stages = new Set<string>();
  const args = new Map<string, string>();

  text.split(/\r?\n/).forEach((content, index) => {
    const arg = /^\s*ARG\s+([A-Za-z_][A-Za-z0-9_]*)=["']?([^"'\s]+)/i.exec(content);
    if (arg?.[1] && arg[2] !== undefined) {
      args.set(arg[1], arg[2]);
      return;
    }

    const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(content);
    if (!from?.[1]) {
      return;
    }
    const image = from[1].replace(
      /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g,
      (whole, name: string) => args.get(name) ?? whole,
    );
    if (from[2]) {
      stages.add(from[2].toLowerCase());
    }
    if (image.toLowerCase() === 'scratch' || stages.has(image.toLowerCase())) {
      return;
    }
    refs.push({ file, line: index + 1, ref: image });
  });
  return refs;
}

/** Why `ref` is not pinned, or `undefined` when it is pinned. */
export function pinProblem(ref: string): string | undefined {
  if (/@sha256:[0-9a-f]{64}$/.test(ref)) {
    return undefined;
  }

  // The tag is whatever follows the last ':' after the last '/' (a ':' before that belongs to a registry port).
  const lastSegment = ref.slice(ref.lastIndexOf('/') + 1);
  const colon = lastSegment.indexOf(':');
  const tag = colon === -1 ? '' : lastSegment.slice(colon + 1);

  if (tag.includes('$')) {
    // Resolved at deploy time, e.g. `${IMAGE_TAG:?...}`. Only a `latest` default is rejected here.
    return /:?-\s*latest\s*\}/.test(tag) ? 'variable tag defaults to latest' : undefined;
  }
  if (lastSegment.includes('$')) {
    return undefined;
  }
  if (tag === '') {
    return 'no tag, Docker would pull latest';
  }
  if (tag === 'latest') {
    return 'uses the latest tag';
  }
  if (!/\d+\.\d+/.test(tag)) {
    return `tag "${tag}" is not a specific version (need at least major.minor)`;
  }
  return undefined;
}

export function findPinProblems(refs: ImageRef[]): PinProblem[] {
  return refs.flatMap((ref) => {
    const reason = pinProblem(ref.ref);
    return reason ? [{ ...ref, reason }] : [];
  });
}

export function isDockerfile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return /^Dockerfile(\..+)?$/.test(name) || name.endsWith('.Dockerfile');
}

export function isYaml(path: string): boolean {
  return /\.ya?ml$/.test(path);
}
