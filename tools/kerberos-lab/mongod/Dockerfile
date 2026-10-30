# SPDX-License-Identifier: GPL-3.0-or-later
# MongoDB Enterprise signs in with Kerberos through Cyrus SASL, whose GSSAPI
# plugin the image does not include.
FROM mongodb/mongodb-enterprise-server:8.0-ubuntu2204@sha256:f56e3e77eaceced486a86ce3f01c857c4eecc2196405ccbe5aebaf0f5cad4a2b
USER root
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libsasl2-modules-gssapi-mit \
  && rm -rf /var/lib/apt/lists/*
COPY start.sh /lab/start.sh
USER mongodb
ENTRYPOINT ["bash", "/lab/start.sh"]
