FROM docker.io/denoland/deno:2.9.10 AS build
WORKDIR /build
COPY . .
RUN sh deploy/build-binary.sh && mv dist/altay-linux-"$(uname -m | sed 's/^aarch64$/arm64/')" dist/altay

# The executable may open ports 80 and 443 without being root.
FROM docker.io/library/debian:trixie-slim AS prepare
RUN apt-get update && apt-get install -y --no-install-recommends libcap2-bin
COPY --from=build /build/dist/altay /usr/local/bin/altay
RUN setcap cap_net_bind_service=+ep /usr/local/bin/altay && install -d -o 1000 -g 1000 -m 0700 /data

FROM docker.io/library/debian:trixie-slim
LABEL org.opencontainers.image.source="https://github.com/alexindigo/altay"
LABEL org.opencontainers.image.licenses="AGPL-3.0-or-later"
COPY --from=prepare /usr/local/bin/altay /usr/local/bin/altay
COPY --from=prepare --chown=1000:1000 /data /data
USER 1000:1000
ENV ALTAY_DATA=/data
# The pages show the commands for it.
ENV ALTAY_INSTALLATION=docker
# Altay also reads /data/altay.toml, if there is one.
WORKDIR /data
VOLUME ["/data"]
# Pages and the certificate check, apps, and the connection between Home and Facade.
EXPOSE 80 443 8443
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s CMD ["altay", "health"]
# Running requests have 5 seconds to end.
STOPSIGNAL SIGTERM
ENTRYPOINT ["altay"]
