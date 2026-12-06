FROM node:24-bookworm-slim AS web
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.34.5
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build \
    && grep -Fq '.search-box' out/_next/static/chunks/*.css \
    && ! grep -Eq '@(apply|theme|custom-variant|variant)[[:space:]]' out/_next/static/chunks/*.css \
    && test -s out/assets/dstu-emblem.png \
    && test -s out/assets/books-regular.svg \
    && test -s out/assets/golos-text-cyrillic.woff2 \
    && test -s out/pdfjs/*/pdf.worker.mjs

FROM rust:1.99.0-bookworm AS backend
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
# Keep compiled dependencies reusable when only application sources change.
RUN mkdir src && printf 'fn main() {}\n' > src/main.rs \
    && cargo build --locked --release \
    && cargo clean --release --package linguistics-mini-app
COPY migrations/ migrations/
COPY src/ src/
RUN cargo build --locked --release

FROM debian:bookworm-slim
COPY --from=backend /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl fonts-dejavu-core fonts-liberation libpq5 libreoffice-impress libreoffice-writer poppler-utils \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=backend /app/target/release/linguistics-mini-app /usr/local/bin/
COPY --from=web /app/out /app/web/out
ENV BIND=0.0.0.0:3000
EXPOSE 3000
USER 10001:10001
CMD ["linguistics-mini-app"]
