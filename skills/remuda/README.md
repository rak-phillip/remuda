# Remuda skill for coding agents

A skill for Claude Code, Codex, pi and other coding agents that creates and manages environments from a
dashboard checkout. Nothing here is part of Remuda: it is an ordinary client of the Environment CRD,
which is the point — anything holding a token can do what this does.

Zero dependencies. Node 20 or newer.

## Install

The skill is a plain [Agent Skills](https://agentskills.io) directory: a `SKILL.md` plus the script it
runs.

**Claude Code** — the repository is a plugin marketplace, so no clone is needed:

```
/plugin marketplace add rak-phillip/remuda
/plugin install remuda@remuda
```

The plugin is versioned with Remuda's releases, so it stays in step with the released controller;
`/plugin marketplace update remuda` picks up a new release.

**Codex, pi and other agents** — clone the repository and link the directory into the agent's skills
directory. A symlink rather than a copy, so the skill moves with the repository:

```sh
mkdir -p ~/.agents/skills
ln -s "$PWD/skills/remuda" ~/.agents/skills/remuda
```

Codex and pi both read `~/.agents/skills`. Claude Code can take the same symlink at
`~/.claude/skills/remuda` instead of the plugin, which is the convenient form while working on the
skill itself. Use one or the other, not both, or the skill is listed twice.

## Configure

```sh
mkdir -p ~/.config/remuda
cat > ~/.config/remuda/config.json <<'JSON'
{
  "rancherUrl": "https://<rancher>",
  "token": "token-xxxxx:yyyyy",
  "clusterId": "local"
}
JSON
chmod 600 ~/.config/remuda/config.json
```

`RANCHER_URL`, `REMUDA_TOKEN`, `REMUDA_CLUSTER`, `REMUDA_OWNER` and `REMUDA_DRY_RUN=1` override the
file. A cluster other than `local` also needs the four pins Fleet cannot read back (only the first
two with `--backend-url`, which has no nested cluster), either as
`PIN_INGRESS_CLASS`, `PIN_STORAGE_CLASS`, `PIN_NESTED_POD_CIDR`, `PIN_NESTED_SERVICE_CIDR` or as a
`pins` object in the file:

```json
{
  "clusterId": "c-m-xxxxxxxx",
  "pins": {
    "ingressClass": "traefik",
    "storageClass": "local-path",
    "nestedPodCidr": "10.44.0.0/16",
    "nestedServiceCidr": "10.45.0.0/16"
  }
}
```

The nested pair must miss the ranges the **target** cluster's own k3s or RKE2 occupies — usually
`10.42.0.0/16` and `10.43.0.0/16`, which is why `10.44`/`10.45` is the first candidate the extension
and the controller both try. A nested k3s sharing its host's CIDRs cannot reach its own CoreDNS and
nothing in the environment recovers from it.

## What it marks an environment with

Every Environment it creates carries the label `remuda.rancher.io/source: agent-skill`, whichever agent
ran it, and the annotation `remuda.rancher.io/agent` naming that agent. The person it belongs to is
`spec.owner`, from `--owner`, `REMUDA_OWNER` or `owner` in the config file.

The agent comes from what the agent sets for its own child processes: `AI_AGENT` (Claude Code, pi), then
`CLAUDECODE`, `PI_CODING_AGENT` or `CODEX_THREAD_ID`, else `unknown`. `REMUDA_AGENT` overrides all of
them.

## Proving it out

```sh
node --test                                   # the naming and spec logic
node remuda.mjs doctor                        # configuration, controller, checkout
REMUDA_DRY_RUN=1 node remuda.mjs create       # ?dryRun=All: the real API server admits,
                                              # defaults and validates, and persists nothing
node remuda.mjs create --print                # the Environment it would send, and no request
```

## The token

A Rancher API token whose user can, on the host (`local`) cluster:

| Resource | Namespace | Verbs |
| --- | --- | --- |
| `environments.remuda.rancher.io` | `rancher-remuda` | `get`, `list`, `create`, `patch`, `delete` |
| `secrets` | `rancher-remuda` | `get` |

`patch` covers rebuild, stop and start, which are each one merge patch of the spec. An environment on a
downstream cluster keeps its bootstrap password beside the workload, so the token also needs `get` on
Secrets in `rancher-remuda` on that cluster. Nothing else: the controller creates the objects an
environment is made of, and deleting the Environment collects them.

The environment's URL is public and its Rancher is a real one. The skill prints the bootstrap password
to the terminal and nowhere else; treat environments as exposed.

`create` and `wait` also finish a new environment's first-run setup, accepting the Rancher EULA for
whoever created it. They log in to the environment's own Rancher as `admin` with the bootstrap password,
so the token above needs nothing more. The session they use is logged out afterwards. `--keep-first-run`
leaves the setup page in place.
