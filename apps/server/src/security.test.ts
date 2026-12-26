import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** What docs/SECURITY.md claims about files no other test runs: images, stack, workflows, and its own evidence. */
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('container stack (T13, T14)', () => {
  const compose = read('infrastructure-v2/compose.yaml');
  // The top-level `services:` block, cut into one text per service.
  const services = (compose.match(/^services:\n([\s\S]*?)^\S/m)?.[1] ?? '')
    .split(/^(?= {2}[\w.-]+:$)/m)
    .filter(Boolean);

  it('hardens every service', () => {
    const hardening = compose.match(/^x-hardening: &hardening\n([\s\S]*?)^\S/m)?.[1] ?? '';
    for (const line of [
      'read_only: true',
      'user: "10001:10001"',
      'cap_drop: [ALL]',
      'security_opt: ["no-new-privileges:true"]',
    ]) {
      expect(hardening).toContain(`  ${line}\n`);
    }
    expect(services.map((service) => service.match(/^ {2}([\w.-]+):/)?.[1])).toEqual(['server', 'web']);
    for (const service of services) {
      expect(service).toContain('<<: *hardening');
      expect(service).toMatch(/^ {4}mem_limit: \d+m$/m);
      // A key next to the merge would replace the hardened value.
      expect(service).not.toMatch(/^ {4}(read_only|user|cap_drop|security_opt|cap_add|privileged|pid|ipc):/m);
    }
  });

  it('mounts no Docker socket and publishes only the web port', () => {
    expect(compose).not.toMatch(/docker\.sock|privileged|network_mode/);
    expect(services.filter((service) => /^ {4}ports:/m.test(service))).toHaveLength(1);
    expect(services.find((service) => /^ {4}ports:/m.test(service))).toMatch(/^ {2}web:/);
  });

  it('hands the master key over as a file, not as a variable', () => {
    expect(compose).toContain('file: ./secrets/rxf_master_key');
    expect(compose).not.toContain('RXF_MASTER_KEY:');
  });

  it.each(['apps/server/Dockerfile', 'apps/web/Dockerfile'])('%s: pinned bases, frozen lockfile, no root', (path) => {
    const dockerfile = read(path);
    const stages = [...dockerfile.matchAll(/^FROM (\S+)(?: AS (\S+))?/gm)];
    const names = stages.map(([, , name]) => name);
    for (const [, base] of stages) {
      // A stage of this file, or the swappable build base, which defaults to one.
      if (base?.startsWith('$') || names.includes(base)) continue;
      expect(base).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
    expect(dockerfile).toContain('pnpm install --frozen-lockfile');
    expect([...dockerfile.matchAll(/^USER (.+)$/gm)].at(-1)?.[1]).toBe('10001:10001');
  });
});

describe('supply chain (T12)', () => {
  const workflows = readdirSync(new URL('.github/workflows/', root)).map((name) => `.github/workflows/${name}`);
  const actions = readdirSync(new URL('.github/actions/', root)).map((name) => `.github/actions/${name}/action.yml`);

  it.each([...workflows, ...actions])('%s: actions are pinned to a commit', (path) => {
    for (const [, action] of read(path).matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
      if (!action?.startsWith('./')) expect(action).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('publishes from main only, after every gate, and deploys only what that workflow signed', () => {
    const ci = read('.github/workflows/ci-v2.yml');
    const jobs = [...(ci.split(/^jobs:\n/m)[1] ?? '').matchAll(/^ {2}([a-z0-9-]+):$/gm)].map(([, name]) => name);
    const publish = ci.slice(ci.indexOf('\n  publish:\n'));
    expect(publish).toContain("github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");
    const needs = publish.match(/needs: \[(.+)\]/)?.[1]?.split(', ') ?? [];
    expect([...needs, 'publish'].sort()).toEqual(jobs.sort());

    const deploy = read('infrastructure-v2/deploy.sh');
    expect(deploy).toContain('/.github/workflows/ci-v2.yml@refs/heads/main}"');
    expect(deploy).toContain('cosign verify --certificate-identity "$IDENTITY" --certificate-oidc-issuer "$ISSUER"');
  });
});

describe('docs/SECURITY.md', () => {
  const document = read('docs/SECURITY.md');
  const rowsOf = (heading: string) => {
    const section = document.split(/^## /m).find((part) => part.startsWith(heading)) ?? '';
    return [...section.matchAll(/^\| ([TV]\d+)\b.*$/gm)].map(([line, id]) => ({ id: id as string, line }));
  };
  const evidence = rowsOf('Nachweise');

  it('names evidence for every threat and every ASVS chapter', () => {
    const claims = [...rowsOf('Bedrohungen'), ...rowsOf('ASVS')].map((row) => row.id);
    expect(claims).toHaveLength(16 + 17);
    expect(evidence.map((row) => row.id)).toEqual(claims);
  });

  it('points to files and tests that exist', () => {
    let tests = 0;
    for (const { id, line } of evidence) {
      for (const [, path, names] of line.matchAll(/\]\(\.\.\/([^)]+)\)((?:[:,] `[^`]+`)*)/g)) {
        expect(existsSync(new URL(path as string, root)), `${id}: ${path}`).toBe(true);
        for (const [, name] of (names ?? '').matchAll(/`([^`]+)`/g)) {
          tests += 1;
          expect(read(path as string), `${id}: ${path}`).toContain(`'${name}'`);
        }
      }
    }
    expect(tests).toBeGreaterThan(80);
  });
});
