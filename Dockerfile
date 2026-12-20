# Pitwall's browser version in one image: the page, the server, ssh and the GitHub CLI.
#
#   docker run -d --name pitwall -p 127.0.0.1:4377:4377 \
#     -v pitwall:/data -v ~/.ssh:/ssh:ro -e GH_TOKEN="$(gh auth token)" \
#     ghcr.io/nirtuttnauer/pitwall
#
# Try it on fictional data, no keys needed:
#   docker run --rm -p 127.0.0.1:4377:4377 -e PITWALL_DEMO=1 ghcr.io/nirtuttnauer/pitwall

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:web

FROM node:22-bookworm-slim
# kubectl, for the Helm chart (charts/pitwall), where Pitwall runs as a pod and reads its own
# cluster with no SSH. Checked against the sha256 Kubernetes publishes beside it.
ARG KUBECTL_VERSION=v1.34.2
ARG TARGETARCH
# The GitHub CLI from GitHub's own apt repository (https://github.com/cli/cli/blob/trunk/docs/install_linux.md).
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-client ca-certificates wget \
 && mkdir -p -m 755 /etc/apt/keyrings \
 && wget -qO /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
 && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends gh \
 && arch="${TARGETARCH:-$(dpkg --print-architecture)}" \
 && wget -qO /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${arch}/kubectl" \
 && echo "$(wget -qO- "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${arch}/kubectl.sha256")  /usr/local/bin/kubectl" | sha256sum -c - \
 && chmod 755 /usr/local/bin/kubectl \
 && apt-get purge -y wget && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY package.json server.js pi-snapshot.sh pi-livelog.sh pi-repo.sh docker-entrypoint.sh ./
COPY src ./src
# src/authors.js imports ../shared/authors.json (shared with the Rust crates).
COPY shared ./shared
# HOST=0.0.0.0 is inside the container only; publish the port as 127.0.0.1:4377:4377.
ENV HOST=0.0.0.0 PORT=4377 PITWALL_DATA=/data PITWALL_CONTAINER=1
VOLUME /data
EXPOSE 4377
LABEL org.opencontainers.image.source="https://github.com/nirtuttnauer/pitwall" \
      org.opencontainers.image.description="Pitwall: see every job on your self-hosted GitHub Actions runners, in your browser" \
      org.opencontainers.image.licenses="Apache-2.0"
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "server.js"]
