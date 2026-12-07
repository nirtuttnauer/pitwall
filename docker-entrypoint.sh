#!/bin/sh
# ssh refuses keys and configs it doesn't own, and a mounted ~/.ssh belongs to the host's
# user, so the container works from its own copy of it (mounted read-only at /ssh).
set -e
mkdir -p /data
if [ -d /ssh ]; then
  rm -rf /root/.ssh && mkdir -p /root/.ssh
  cp -R /ssh/. /root/.ssh/
  chown -R root:root /root/.ssh
  chmod 700 /root/.ssh
  find /root/.ssh -type f -exec chmod 600 {} +
  if [ -f /root/.ssh/config ]; then
    # A Mac's config names its own home (/Users/you/.ssh/...) and macOS-only options;
    # point the paths here and let ssh skip what Linux doesn't know.
    sed -i -E 's#(/Users|/home)/[^/[:space:]]+/\.ssh#/root/.ssh#g' /root/.ssh/config
    { echo 'IgnoreUnknown UseKeychain,AddKeysToAgent'; cat /root/.ssh/config; } > /root/.ssh/config.tmp
    mv /root/.ssh/config.tmp /root/.ssh/config && chmod 600 /root/.ssh/config
  fi
fi
exec "$@"
