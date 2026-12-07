# Contributing

Use the development commands in README.md. Unit tests use botocore Stubber and
synthetic credentials. The Docker integration suite creates a separate project,
disables AWS network access, exposes no host ports and removes its test resources.
Do not add production credentials or customer recipients to tests or workflows.

For changes to provisioning, cover idempotency, ownership, interrupted runs,
private-file failures and permissions as well as success. Keep access-key secrets
out of CloudFormation outputs. Use a disposable AWS staging account for the
acceptance cases in docs/operations.md before claiming a stable installer release.

For bridge changes, preserve upstream notices and complete corresponding source.
Pin the upstream commit/archive checksum and base image, explain the patch, then
run upstream regression and database integration tests. Contributions to this
combined kit are under AGPL-3.0-only; see LICENSE and NOTICE.
