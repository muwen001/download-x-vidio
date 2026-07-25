#!/usr/bin/env python3
"""Generate a Chrome extension RSA keypair, write the public key into
manifest.json's "key" field, and print the resulting fixed extension ID.

The "key" field is the RSA public key in SubjectPublicKeyInfo DER form,
base64-encoded (single line, no PEM guards, no newlines). Chrome derives
the extension ID as:  hex(sha256(pubkey_der)[:16])  -> 32 lowercase hex chars.

Run once; this is permanent for the project's lifetime. The private key is
saved alongside (host/key.pem) in case we ever want to publish to the Chrome
Web Store (which requires the .crx signed with this private key).
"""
import base64
import hashlib
import json
import os

from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MANIFEST = os.path.join(ROOT, "extension", "manifest.json")
PRIV_KEY_PATH = os.path.join(HERE, "key.pem")


def chrome_extension_id(pubkey_der: bytes) -> str:
    digest = hashlib.sha256(pubkey_der).digest()
    # Chrome derives the extension ID as base-16 of the first 16 bytes of
    # SHA256(pubkey), using the letter alphabet a-p (NOT 0-9a-f), and each
    # byte produces TWO characters (high nibble then low nibble). The result
    # is 32 chars, all in a-p. Verified against real Chrome extension IDs
    # (e.g. this project's actual ID = hjdnnegnekoefcaokmfodjmokdmepemp).
    out = []
    for b in digest[:16]:
        out.append(chr(ord("a") + ((b >> 4) & 0xF)))
        out.append(chr(ord("a") + (b & 0xF)))
    return "".join(out)


def main() -> None:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_der = private_key.public_key().public_bytes(
        Encoding.DER, PublicFormat.SubjectPublicKeyInfo
    )
    key_b64 = base64.b64encode(pub_der).decode("ascii")
    ext_id = chrome_extension_id(pub_der)

    priv_pem = private_key.private_bytes(
        Encoding.PEM, PrivateFormat.TraditionalOpenSSL, NoEncryption()
    ).decode("ascii")
    with open(PRIV_KEY_PATH, "w") as f:
        f.write(priv_pem)
    os.chmod(PRIV_KEY_PATH, 0o600)
    print(f"wrote private key: {PRIV_KEY_PATH}")

    with open(MANIFEST) as f:
        manifest = json.load(f)
    manifest["key"] = key_b64
    with open(MANIFEST, "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print(f"patched manifest: {MANIFEST}")
    print(f"public key (key field): {key_b64[:60]}...({len(key_b64)} chars)")
    print(f"FIXED EXTENSION ID: {ext_id}")
    print()
    print("Next steps:")
    print(f"  1. Reload the unpacked extension at chrome://extensions")
    print(f"     - its ID will now be {ext_id} (stable forever).")
    print(f"  2. host/install_host.sh {ext_id}")
    print(f"  3. Fully quit Chrome (Cmd+Q) and reopen.")


if __name__ == "__main__":
    main()
