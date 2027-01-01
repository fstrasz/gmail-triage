# Node 24, not 20: `node:sqlite` is a built-in from Node 22 onward, and the
# Events of Interest store uses it. On 20 it throws ERR_UNKNOWN_BUILTIN_MODULE.
# Bumping the base is what avoids adding better-sqlite3, which on Alpine/musl
# would mean compiling a native module (python3 + make + g++ in the image).
# NOTE: `docker compose up -d --force-recreate` does NOT pick up a change to
# this file — the image must be rebuilt (`up -d --build`).
FROM node:24-alpine
WORKDIR /app

# Install dependencies
COPY app/package.json .
RUN npm install

# Copy app files
COPY app/triage.js .
COPY app/lib ./lib

# NOTE: config (.env, credentials.json, token.json, *.json) is NOT baked into the
# image — it is bind-mounted at runtime via compose.yaml. Baking secrets here was
# redundant (the mounts override them) and left credentials in the image layers.

EXPOSE 3000
# node runs directly so a crash or an out-of-memory kill ends the container and
# compose's restart policy brings it back. New code loads when deploy.ps1 recreates
# the container.
CMD ["node", "--max-old-space-size=384", "triage.js"]
