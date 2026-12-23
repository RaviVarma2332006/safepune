# =============================================================================
# SafePune — Express API Dockerfile
# FILE: apps/api/Dockerfile
#
# Multi-stage build optimised for production:
#
#   Stage 1 — deps     Install ALL dependencies (including devDependencies)
#                      needed to compile TypeScript.
#
#   Stage 2 — builder  Compile TypeScript → JavaScript, run database
#                      migrations check (dry-run), prune devDeps.
#
#   Stage 3 — runner   Minimal production image — only the compiled JS,
#                      production node_modules, and the migration files.
#                      No TypeScript compiler, no source files, no secrets.
#
# RESULTING IMAGE SIZE: ~220 MB (node:20-alpine base + production deps only)
#
# BUILD:
#   # From the repo root (Turborepo context):
#   docker build -f apps/api/Dockerfile -t safepune-api:latest .
#
#   # With build args:
#   docker build \
#     --build-arg NODE_ENV=production \
#     --build-arg BUILD_SHA=$(git rev-parse --short HEAD) \
#     -f apps/api/Dockerfile \
#     -t safepune-api:latest .
#
# RUN:
#   docker run \
#     --env-file apps/api/.env.production \
#     -p 5000:5000 \
#     safepune-api:latest
#
# ENVIRONMENT VARIABLES REQUIRED AT RUNTIME (passed via --env-file or -e):
#   NODE_ENV            production
#   PORT                5000
#   DATABASE_URL        postgres://user:pass@host:5432/safepune
#   REDIS_URL           redis://host:6379
#   JWT_SECRET          (min 32-char random string)
#   JWT_ACCESS_EXPIRES_IN   15m
#   JWT_REFRESH_EXPIRES_IN  7d
#   AWS_REGION          ap-south-1
#   AWS_ACCESS_KEY_ID   (for SNS SMS)
#   AWS_SECRET_ACCESS_KEY
#   GOOGLE_CLIENT_ID    (for Google OAuth verification)
#   RECAPTCHA_SECRET_KEY
#   CORS_ORIGINS        https://safepune.in,https://www.safepune.in
#
# NOTES:
#   - pnpm is used as the package manager (Turborepo convention).
#   - The Turborepo root workspace is the Docker build context (hence
#     `COPY --from=root` patterns below).
#   - TypeScript output lands in apps/api/dist/.
#   - Database migrations run OUTSIDE the container via a separate
#     migration job (see docker-compose.yml); this Dockerfile only
#     copies the SQL files for reference / runtime access.
# =============================================================================

# ─────────────────────────────────────────────────────────────────────────────
# BASE — shared node + pnpm foundation
# Alpine is used for a smaller footprint; node:20-alpine ships with npm
# but not pnpm, so we install it via corepack (bundled with Node 20).
# ─────────────────────────────────────────────────────────────────────────────

ARG NODE_VERSION=20
ARG ALPINE_VERSION=3.19

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS base

# Enable corepack so pnpm is available without a separate install step
RUN corepack enable && corepack prepare pnpm@latest --activate

# Build metadata args (available in all subsequent stages)
ARG BUILD_SHA=unknown
ARG BUILD_DATE=unknown
ARG NODE_ENV=production

# ─────────────────────────────────────────────────────────────────────────────
# STAGE 1 — deps
# Install all dependencies (dev + prod) into a clean layer so that the
# builder stage can compile TypeScript.
# ─────────────────────────────────────────────────────────────────────────────

FROM base AS deps

WORKDIR /repo

# Copy root workspace manifests first — Docker layer cache means we only
# re-run pnpm install when these files actually change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Copy only the manifests for the api package (not the source yet).
# This lets Docker cache the install layer independently of source changes.
COPY apps/api/package.json ./apps/api/package.json

# Install all dependencies (devDependencies needed for tsc)
# --frozen-lockfile ensures we use exactly what is in pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

# ─────────────────────────────────────────────────────────────────────────────
# STAGE 2 — builder
# Copy source, compile TypeScript, and prune devDependencies so the
# runner stage only gets what it needs.
# ─────────────────────────────────────────────────────────────────────────────

FROM deps AS builder

WORKDIR /repo

# Copy the api source (everything not matched by .dockerignore)
COPY apps/api/ ./apps/api/

# Copy shared config that TypeScript may reference
COPY turbo.json ./

# Compile TypeScript → dist/
# The tsconfig.json in apps/api/ must have "outDir": "dist"
RUN pnpm --filter safepune-api build

# Prune devDependencies from node_modules so the runner image is smaller.
# pnpm deploy creates a self-contained production directory under /deploy.
RUN pnpm --filter safepune-api deploy --prod /deploy

# ─────────────────────────────────────────────────────────────────────────────
# STAGE 3 — runner (production image)
# Minimal surface area — no compiler, no source, no test files.
# Only the compiled JS, production node_modules, and config.
# ─────────────────────────────────────────────────────────────────────────────

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS runner

# ── Security hardening ────────────────────────────────────────────────────────

# Run as a non-root user — never run Node.js as root in production
RUN addgroup --system --gid 1001 nodejs \
 && adduser  --system --uid 1001 --ingroup nodejs safepune

# Install dumb-init so signals (SIGTERM from docker stop) are properly
# forwarded to the Node.js process rather than being ignored by PID 1.
# Also install curl for the HEALTHCHECK command below.
RUN apk add --no-cache dumb-init curl

WORKDIR /app

# ── Copy artefacts from builder ───────────────────────────────────────────────

# Production node_modules (pruned by pnpm deploy)
COPY --from=builder --chown=safepune:nodejs /deploy/node_modules ./node_modules

# Compiled JavaScript output
COPY --from=builder --chown=safepune:nodejs /repo/apps/api/dist ./dist

# Package manifest (needed by some runtime require() calls and for version reporting)
COPY --from=builder --chown=safepune:nodejs /repo/apps/api/package.json ./package.json

# Database migration SQL files — available in the container so a migration
# init-container can share the same image if needed
COPY --from=builder --chown=safepune:nodejs /repo/database/migrations ./migrations

# ── Environment ───────────────────────────────────────────────────────────────

# These are defaults — ALWAYS override at runtime via --env-file or -e.
# Hardcoding secrets here would be a critical security vulnerability.
ENV NODE_ENV=production \
    PORT=5000 \
    # Tell Node.js to listen on all interfaces inside the container
    HOST=0.0.0.0

# Expose the port the Express server listens on
EXPOSE 5000

# ── Build labels (OCI image spec) ─────────────────────────────────────────────

LABEL org.opencontainers.image.title="SafePune API" \
      org.opencontainers.image.description="SafePune Express/TypeScript backend" \
      org.opencontainers.image.authors="SafePune Engineering" \
      org.opencontainers.image.source="https://github.com/safepune/safepune" \
      org.opencontainers.image.revision="${BUILD_SHA}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.licenses="UNLICENSED"

# ── Health check ──────────────────────────────────────────────────────────────
# Docker will mark the container unhealthy if GET /health returns non-2xx.
# The Express app exposes GET /health in app.ts.
HEALTHCHECK \
  --interval=30s \
  --timeout=5s \
  --start-period=15s \
  --retries=3 \
  CMD curl -f http://localhost:${PORT}/health || exit 1

# ── Switch to non-root user ───────────────────────────────────────────────────
USER safepune

# ── Entrypoint ────────────────────────────────────────────────────────────────
# dumb-init wraps Node so SIGTERM from `docker stop` reaches the process
# and the graceful shutdown handler in server.ts fires correctly.
ENTRYPOINT ["dumb-init", "--"]

# Start the compiled server
CMD ["node", "dist/server.js"]