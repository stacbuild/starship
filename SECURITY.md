# Security policy

## Supported versions

Security fixes land in the latest `0.x` release of `@stacbuild/starship`. Upgrade to it before you
report.

## Report a vulnerability

Report privately through GitHub's Private Vulnerability Reporting: open the repository's
**Security** tab and choose **Report a vulnerability**. Never open a public issue for a
vulnerability. Include the affected version, the steps to reproduce, and the impact.

## Threat model

Starship runs inside a repository's own toolchain with the permissions of the user or CI job that
runs it. It imports and executes `starship.config.ts`, `oxlint.config.ts`, and oracle files, and
runs the `command` triggers in `sunsets.yaml` as shell commands, so all of them are trusted host
code. A report that needs an attacker to control those files is out of scope. In scope: Starship
writing outside the repository and its temporary directories, or executing anything from a file
it reads only as data, such as a `package.json`, `papercuts.yaml`, or `oracles.lock`.
