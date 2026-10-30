#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Starts mongod with Kerberos as the only sign-in method. On first start it
# creates the $external user alice@BURROWLY.LAB and a small lab.things
# collection, using the localhost exception before authorization is on.
set -euo pipefail

until [ -s /keytabs/mongodb.keytab ]; do sleep 1; done

if [ ! -f /data/db/.burrowly-lab ]; then
  mongod --dbpath /data/db --bind_ip 127.0.0.1 --fork --logpath /tmp/init.log
  mongosh --quiet --eval '
    db.getSiblingDB("$external").createUser({
      user: "alice@BURROWLY.LAB",
      roles: [{ role: "readWriteAnyDatabase", db: "admin" }],
    });
    db.getSiblingDB("lab").things.insertMany([{ name: "ticket" }, { name: "keytab" }]);
  '
  mongod --dbpath /data/db --shutdown
  touch /data/db/.burrowly-lab
fi

exec mongod --dbpath /data/db --bind_ip_all --auth \
  --setParameter authenticationMechanisms=GSSAPI \
  --setParameter saslHostName=localhost
