#!/usr/bin/env bash
# Checks that an image index in a local OCI layout carries a build provenance statement and an SBOM, and writes the SBOM out.
# Usage: scripts/check-attestations.sh <oci-layout-dir> <index-digest> <sbom-output-file>
# Hardening plan P2: the SBOM and the provenance must travel with the image, and the SBOM must list packages (an empty one proves nothing).
set -euo pipefail
layout="$1"; digest="$2"; sbom_out="$3"
blob() { echo "$layout/blobs/sha256/${1#sha256:}"; }
index="$(blob "$digest")"
test -s "$index"
provenance=0; sbom=0
while read -r manifest; do
  while read -r layer predicate; do
    case "$predicate" in
      https://slsa.dev/provenance/*) provenance=$((provenance + 1)) ;;
      https://spdx.dev/Document*)
        sbom=$((sbom + 1))
        # The layer is an in-toto statement; the SPDX document is its predicate.
        jq '.predicate' "$(blob "$layer")" > "$sbom_out"
        ;;
    esac
  done < <(jq -r '.layers[] | "\(.digest) \(.annotations["in-toto.io/predicate-type"] // "")"' "$(blob "$manifest")")
done < <(jq -r '.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest") | .digest' "$index")
echo "provenance statements: ${provenance}, SBOMs: ${sbom}"
[ "$provenance" -ge 1 ] || { echo "::error::the image carries no build provenance statement"; exit 1; }
[ "$sbom" -ge 1 ] || { echo "::error::the image carries no SBOM"; exit 1; }
packages="$(jq '.packages | length' "$sbom_out")"
echo "packages listed in the SBOM: ${packages}"
[ "$packages" -ge 20 ] || { echo "::error::the SBOM lists only ${packages} packages; it looks empty"; exit 1; }
