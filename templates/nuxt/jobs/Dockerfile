FROM node:24-slim
# The Sandbox Task runs in a Docker container next to this one. Mount the host Docker socket at /var/run/docker.sock.
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY .output .output
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
