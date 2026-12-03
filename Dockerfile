# syntax=docker/dockerfile:1

# Base image pinned by digest. Dependabot proposes a new digest when the tag moves; the weekly rebuild also picks up
# Alpine security fixes through `apk upgrade` below.
# The Alpine branch matters because Chromium comes from it: Alpine 3.22 stopped at Chromium 142 (hundreds of unfixed Chromium advisories,
# found by the Grype scan in build.yml on 2026-12-02; Trivy does not see them because Alpine's own advisory list omits Chromium), while
# 3.24 ships Chromium 158. Move to the newest Alpine branch that the node image offers, and re-check the scan after every move.
ARG NODE_IMAGE=node:22-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Exactly the locked versions, production dependencies only, no install scripts.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM ${NODE_IMAGE}

# Chromium and fonts come from Alpine's own repositories, so Alpine's security updates apply. tini is PID 1 so signals reach
# Node and stray Chromium processes are reaped.
RUN apk upgrade --no-cache \
 && apk add --no-cache chromium tini font-noto font-noto-emoji \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
# The last line removes the package managers that ship with the Node base image. The service never runs them, and their bundled
# libraries are a regular source of vulnerability reports. Dependencies are installed in the build stage above.

ENV NODE_ENV=production \
    HOME=/tmp \
    PORT=3000 \
    CHROME_BIN=/usr/bin/chromium \
    NODE_OPTIONS=--max-old-space-size=384 \
    UV_THREADPOOL_SIZE=16

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY lib ./lib

# Runs as the unprivileged "node" user that the base image provides.
USER node
EXPOSE 3000

# /healthz answers 200 only while the browser is connected and the service is not shutting down.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

# -g sends the stop signal to the whole process group, so the browser and its helpers hear it too.
ENTRYPOINT ["/sbin/tini", "-g", "--"]
CMD ["node", "server.js"]
