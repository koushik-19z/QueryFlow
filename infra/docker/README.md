# infra/docker

| File | Purpose |
|------|---------|
| [`../../Dockerfile`](../../Dockerfile) | The one application image (web build stage + Python runtime). It lives at the repository root because the build context is the whole repository. |
| [`../../docker-compose.yml`](../../docker-compose.yml) | Full local stack: `platform-db`, `university-db` and `app` on http://localhost:8000. |
| [`docker-compose.db.yml`](docker-compose.db.yml) | The two databases only, for running the API from source against real PostgreSQL containers. |

Every password in these files is a local-only placeholder. Deployment options and
their caveats are in [`docs/DEPLOYMENT.md`](../../docs/DEPLOYMENT.md).
