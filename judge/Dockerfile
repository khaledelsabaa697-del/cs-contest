# Throwaway judge image. Student code never runs as root and never sees the
# network or the host filesystem (see docker.js for the docker run flags).
FROM gcc:13

RUN useradd -m -u 10001 -s /bin/sh judge \
    && mkdir -p /work \
    && chown -R 10001:10001 /work

USER 10001:10001
WORKDIR /work
