# syntax=docker/dockerfile:1.12
# The `catodi-worker` image: the worker compiled by Bun into one binary, plus a pinned BtbN GPL ffmpeg (libx264 for
# the CPU fallback; VAAPI, QSV and NVENC inside, chosen by the device mapping in compose). Architecture §12.
# Build from the repo root: docker buildx build -f workers/transcode/Dockerfile -t catodi-worker .
# Limits, figures and the ffmpeg licence: deploy/gitea-runner-limits.md.
# glibc Bun, so the compiled binary links against glibc like the runtime below.
ARG BUN_IMAGE=oven/bun:1.4.5-debian

# --- binary: a self-contained linux-x64 executable ---
FROM ${BUN_IMAGE} AS binary
WORKDIR /src
ENV BUN_INSTALL_CACHE_DIR=/bun-cache
COPY . .
RUN --mount=type=cache,target=/bun-cache bun install --frozen-lockfile --production --filter @catodi/worker
# cpu-worker.ts: the Bun Worker for CPU-heavy steps (jobs.ts offThread) is a second entry point.
RUN bun build --compile --target=bun-linux-x64 --outfile /out/catodi-worker workers/transcode/main.ts workers/transcode/cpu-worker.ts

# --- ffmpeg: BtbN's monthly autobuild (kept upstream), shared libraries variant, checksum pinned ---
# GPL-3.0; ffmpeg n8.1.3 with about 120 libraries linked in (x264, x265, libva, vpl, nvenc, ...). Its Corresponding
# Source is stored next to the image by deploy/ffmpeg-source.sh (worker.yml); /opt/ffmpeg/SOURCE.txt and the label
# below point to it. A new pin changes the URL here, the values in that script and ffmpeg-SOURCE.txt.
FROM alpine:3.24 AS ffmpeg
RUN apk add --no-cache xz
ADD --checksum=sha256:202fe67679a0860b155817a0907ffcc5c1ea82e186acaa21cb87d307f54fd59a \
  https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/ffmpeg-n8.1.3-27-g8dca1586f4-linux64-gpl-shared-8.1.tar.xz \
  /ffmpeg.tar.xz
RUN mkdir /ff && tar -xJf /ffmpeg.tar.xz -C /ff --strip-components 1 \
  && mkdir -p /opt/ffmpeg/bin && mv /ff/bin/ffmpeg /ff/bin/ffprobe /opt/ffmpeg/bin/ \
  && mv /ff/lib /ff/LICENSE.txt /opt/ffmpeg/ && rm -rf /opt/ffmpeg/lib/pkgconfig /opt/ffmpeg/lib/*.a

# --- runtime: glibc (BtbN builds and the Bun binary need it); uid 1000 like the server image ---
FROM debian:trixie-slim
# The Intel VAAPI driver (D18): iHD from Debian non-free, with libva and libdrm; vainfo for the VAAPI self-check and
# reports. libvulkan1: the Vulkan loader for libplacebo (HDR tone mapping on NVIDIA). NVENC needs nothing more: the
# NVIDIA runtime mounts the driver's libraries at run time, Vulkan's ICD included with the `graphics` capability.
RUN sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources \
  && apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends intel-media-va-driver-non-free libva2 libva-drm2 libdrm2 vainfo libvulkan1 libmfx-gen1.2 \
  && rm -rf /var/lib/apt/lists/*
# The runtime's Vulkan ICD names libGLX_nvidia, which cannot create an instance without a display (measured on the
# RTX 5090, driver 615.78); the EGL library is the same driver headless. Added, not replacing, so nothing else changes.
RUN mkdir -p /etc/catodi && printf '%s' '{"file_format_version":"1.0.1","ICD":{"library_path":"libEGL_nvidia.so.0","api_version":"1.3.0"}}' > /etc/catodi/nvidia-egl-icd.json
RUN useradd -u 1000 -m catodi && mkdir /data /cache && chown catodi:catodi /data /cache
COPY --from=ffmpeg /opt/ffmpeg /opt/ffmpeg
COPY workers/transcode/ffmpeg-SOURCE.txt /opt/ffmpeg/SOURCE.txt
LABEL tv.catodi.ffmpeg.source="https://github.com/catodi-tv/catodi/releases/download/ffmpeg-source-n8.1.3-27-g8dca1586f4-linux64-gpl-shared-8.1/"
COPY --from=binary /out/catodi-worker /usr/local/bin/catodi-worker
ENV PATH=/opt/ffmpeg/bin:$PATH LD_LIBRARY_PATH=/opt/ffmpeg/lib \
  NVIDIA_DRIVER_CAPABILITIES=compute,video,utility,graphics VK_ADD_DRIVER_FILES=/etc/catodi/nvidia-egl-icd.json
# Fails the build when ffmpeg cannot load its libraries or lost libx264.
RUN ffmpeg -hide_banner -version >/dev/null && ffmpeg -hide_banner -encoders | grep -q libx264
USER catodi
CMD ["catodi-worker"]
