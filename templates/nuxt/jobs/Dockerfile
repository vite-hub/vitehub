FROM node:24-slim
# Each Sandbox Task runs in a Docker container next to this one, so the image needs the docker CLI and a daemon.
# Warning: a mounted /var/run/docker.sock gives this container root on the host. Run Jobs on its own VM,
# or set DOCKER_HOST to a socket proxy or a remote daemon that only runs Sandbox containers.
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY .output .output
# The SQLite database. The server applies pending migrations when it starts.
VOLUME /app/.vitehub/data
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
