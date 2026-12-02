# Security policy

Boglya handles sign-in, passkeys, an OAuth server for MCP clients and private family data, so security reports are very welcome.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through GitHub instead: open the repository's **Security** tab and choose **Report a vulnerability**. Include what you found, the steps to reproduce it, the version or commit, and the impact you expect.

You can expect a first answer within a week. Once a fix is ready, it is released and the report is published as a GitHub security advisory, with credit if you want it.

## Supported versions

Only the latest commit on `main` gets security fixes. Self-hosted instances should update to it.

## Testing

Test against your own instance (see [docs/operator.md](docs/operator.md)). Do not test against Boglya instances you do not operate, and do not access, change or delete other people's data.
