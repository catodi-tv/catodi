# The Tizen packaging image: Bun plus Samsung's Tizen Studio web CLI (`tizen`), from the public installer at
# download.tizen.org (pinned by version and sha256). Built and used by .github/workflows/tests.yml:
#   docker build -t catodi-tizen-cli apps/tv-web/tizen
# The installer refuses root, so it runs as `tizen`; the CLI itself works as root, so a mounted checkout is writable.
FROM oven/bun:1.4.5
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends zip unzip ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* && useradd -m tizen
USER tizen
ARG STUDIO=6.1
ARG SHA256=7f33fe09eda4eb5d50463cf997e8f676d455060720470070ae1932994413aaf4
RUN cd /tmp && curl -fsSL -o i.bin \
    "https://download.tizen.org/sdk/Installer/tizen-studio_${STUDIO}/web-cli_Tizen_Studio_${STUDIO}_ubuntu-64.bin" \
  && echo "${SHA256}  i.bin" | sha256sum -c - && chmod +x i.bin \
  && ./i.bin --accept-license /home/tizen/tizen-studio >/dev/null && rm -rf i.bin /home/tizen/.package-manager/run
USER root
ENV PATH=/home/tizen/tizen-studio/tools/ide/bin:$PATH
