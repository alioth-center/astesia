FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

RUN apt-get update \
    && apt-get install -y --no-install-recommends ripgrep fd-find tini \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd

RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0 \
    && rm -rf /root/.npm

RUN mkdir -p /var/lib/pi-agent /var/tmp/pi /out /opt/task /workspace \
    && chmod 1777 /var/lib/pi-agent /var/tmp/pi /out

ENV PI_OFFLINE=1 \
    PI_SKIP_VERSION_CHECK=1 \
    PI_CODING_AGENT_DIR=/var/lib/pi-agent \
    TMPDIR=/var/tmp/pi

USER node
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--version"]
