FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

# TODO(skeleton): Install ripgrep, fd-find and tini and link fd.
# TODO(skeleton): Install @earendil-works/pi-coding-agent@1.10.0 globally.
# TODO(skeleton): Create the runtime and mount directories and set permissions.

ENV PI_OFFLINE=1 \
    PI_SKIP_VERSION_CHECK=1 \
    PI_CODING_AGENT_DIR=/var/lib/pi-agent \
    TMPDIR=/var/tmp/pi

USER node
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--version"]
