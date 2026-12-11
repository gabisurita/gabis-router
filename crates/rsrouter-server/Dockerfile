# syntax=docker/dockerfile:1

FROM --platform=linux/amd64 rust:1-alpine AS builder

RUN apk add --no-cache \
    build-base \
    ca-certificates \
    musl-dev

WORKDIR /src

# Copy Cargo workspace manifests first to cache dependency compilation.
COPY Cargo.toml Cargo.lock ./
COPY crates/route-tools/Cargo.toml crates/route-tools/Cargo.toml
COPY crates/rsrouter-server/Cargo.toml crates/rsrouter-server/Cargo.toml
COPY crates/rsrouter-wasm/Cargo.toml crates/rsrouter-wasm/Cargo.toml
COPY subrepos/brouter-rs/Cargo.toml subrepos/brouter-rs/Cargo.toml
COPY subrepos/brouter-rs/README.md subrepos/brouter-rs/README.md

# Build third-party dependencies with stub sources.
RUN mkdir -p crates/route-tools/src/bin \
        crates/rsrouter-server/src \
        crates/rsrouter-wasm/src \
        subrepos/brouter-rs/src \
    && echo "" > crates/route-tools/src/lib.rs \
    && echo "fn main() {}" > crates/route-tools/src/bin/build_cycle_tiles.rs \
    && echo "" > crates/rsrouter-server/src/lib.rs \
    && echo "fn main() {}" > crates/rsrouter-server/src/main.rs \
    && echo "" > crates/rsrouter-wasm/src/lib.rs \
    && echo "" > subrepos/brouter-rs/src/lib.rs \
    && RUSTFLAGS="-C target-feature=+crt-static" \
       cargo build --release --locked -p rsrouter-server --target x86_64-unknown-linux-musl \
    && rm -rf crates/route-tools/src crates/rsrouter-server/src crates/rsrouter-wasm/src subrepos/brouter-rs/src

# Copy workspace sources and build the stripped static musl binary.
COPY crates/route-tools/src crates/route-tools/src
COPY crates/rsrouter-server/src crates/rsrouter-server/src
COPY crates/rsrouter-wasm/src crates/rsrouter-wasm/src
COPY subrepos/brouter-rs/src subrepos/brouter-rs/src

RUN touch crates/route-tools/src/lib.rs \
        crates/rsrouter-server/src/lib.rs \
        crates/rsrouter-server/src/main.rs \
        subrepos/brouter-rs/src/lib.rs \
    && RUSTFLAGS="-C target-feature=+crt-static" \
       cargo build --release --locked -p rsrouter-server --target x86_64-unknown-linux-musl \
    && strip target/x86_64-unknown-linux-musl/release/rsrouter-server \
    && if readelf -l target/x86_64-unknown-linux-musl/release/rsrouter-server | grep -q INTERP; then \
         echo "ERROR: rsrouter-server is not statically linked" >&2; exit 1; \
       fi

# Stage the minimal root filesystem for FROM scratch.
COPY profiles /rootfs/profiles
RUN mkdir -p /rootfs/cache /rootfs/tmp /rootfs/etc/ssl/certs \
    && cp target/x86_64-unknown-linux-musl/release/rsrouter-server /rootfs/rsrouter-server \
    && cp /etc/ssl/certs/ca-certificates.crt /rootfs/etc/ssl/certs/ca-certificates.crt \
    && chmod 1777 /rootfs/tmp \
    && chown -R 65532:65532 /rootfs/cache /rootfs/tmp

FROM --platform=linux/amd64 scratch

COPY --from=builder /rootfs /

ENV RSROUTER_HOST=0.0.0.0 \
    RSROUTER_PORT=8080 \
    RSROUTER_PROFILES_DIR=/profiles \
    RSROUTER_CACHE_DIR=/cache \
    RSROUTER_R2_BASE_URL=https://tiles.surita.dev/segments4 \
    RSROUTER_MAX_CACHE_MB=5500 \
    RSROUTER_MAX_CONCURRENCY=3 \
    RSROUTER_MAX_QUEUE=16 \
    RSROUTER_MAX_ROUTE_KM=1500

EXPOSE 8080
USER 65532:65532

ENTRYPOINT ["/rsrouter-server"]
