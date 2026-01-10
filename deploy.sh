#!/bin/bash
# Dummy deploy script to inhibit default post-receive hook
# All deployment is handled by install.sh after rsync
#
# The default bkp-infra post-receive hook would try to deploy static
# content as git:git, but we need http:http for the generated data files.
# This script does nothing - install.sh handles everything.

exit 0
