#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Creates the BURROWLY.LAB realm on first start: the user alice and the
# service principal mongod signs in as, whose key goes to the shared keytab.
# Lab-only passwords: never reuse them anywhere.
set -eu
REALM=BURROWLY.LAB

if [ ! -f /var/lib/krb5kdc/principal ]; then
  kdb5_util create -s -r "$REALM" -P lab-master-password
  kadmin.local -q "addprinc -pw alice-lab-password alice@$REALM"
  kadmin.local -q "addprinc -randkey mongodb/localhost@$REALM"
fi

# Written beside the keytab and renamed, so mongod never reads half a file.
rm -f /keytabs/mongodb.keytab.tmp
kadmin.local -q "ktadd -norandkey -k /keytabs/mongodb.keytab.tmp mongodb/localhost@$REALM"
chmod 644 /keytabs/mongodb.keytab.tmp
mv /keytabs/mongodb.keytab.tmp /keytabs/mongodb.keytab

exec krb5kdc -n
