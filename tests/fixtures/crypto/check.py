#!/usr/bin/env python3
"""Computes every value in vectors.json again, without any code of Altay.

Written from the Home-Facade API, sections 4 to 6. Needs only `cryptography`.
"""
import base64
import hashlib
import hmac
import json
import pathlib
import struct
import sys

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HEADER_FIELDS = {
    "item": ["name", "contentType", "uid"],
    "props": ["displayName", "color", "order", "description", "timezone", "components"],
    "deleted": ["name"],
}
REVISION_FIELDS = ["collection", "object", "rev", "key", "replaces", "kind", "time", "uidTag"]
KEYRING_FIELDS = ["device", "version", "verifier"]


def base32(data):
    return base64.b32encode(data).decode().rstrip("=").lower()


def base64_text(data):
    return base64.b64encode(data).decode()


def phrase_key(typed, salt, username):
    """K_phrase: the only slow step. OpenSSL computes it here."""
    phrase = typed.replace("-", "").replace(" ", "").lower()
    return hashlib.scrypt(phrase.encode(), salt=bytes.fromhex(salt) + username.encode(),
                          n=65536, r=8, p=2, maxmem=2**27, dklen=32)


def mark(rev):
    return base64.urlsafe_b64encode(hashlib.sha256(rev.encode()).digest()[:9]).decode()


def hkdf(root, info):
    """RFC 5869 with SHA-256. One block is exactly the 32 bytes needed."""
    extracted = hmac.digest(b"altay/v1", root, "sha256")
    return hmac.digest(extracted, info.encode() + b"\x01", "sha256")


def tag(index_key, kind, value):
    message = kind.encode() + b"\x00" + (value or "").encode()
    return base32(hmac.digest(index_key, message, "sha256")[:16])


def associated(label, record, fields):
    lines = [label]
    for field in fields:
        value = record[field]
        if isinstance(value, list):
            value = ",".join(value)
        lines.append("-" if value is None or value == "" else str(value))
    return "\n".join(lines)


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def padded(header, body):
    data = struct.pack(">I", len(header)) + header + struct.pack(">I", len(body)) + body
    return data + bytes(-len(data) % 512)


def sealed(key, nonce, data, plaintext):
    return base64_text(b"\x01" + nonce + AESGCM(key).encrypt(nonce, plaintext, data.encode()))


def opens(key, text, data):
    raw = base64.b64decode(text, validate=True)
    try:
        return AESGCM(key).decrypt(raw[1:13], raw[13:], data.encode())
    except InvalidTag:
        return None


class Checker:
    def __init__(self):
        self.count = 0
        self.failed = []

    def equal(self, title, found, expected):
        self.count += 1
        if found != expected:
            self.failed.append(title)


def check_text(check, vectors):
    for case in vectors["ids"]:
        check.equal("id", base32(bytes.fromhex(case["bytes"])), case["id"])
    for case in vectors["marks"]:
        check.equal("mark", mark(case["rev"]), case["mark"])
    for case in vectors["etags"]:
        etag = '"' + case["rev"] + "~" + "".join(case["replaces"]) + '"'
        check.equal("etag", etag, case["etag"])


def check_keys(check, vectors):
    for case in vectors["keys"]:
        key = hkdf(bytes.fromhex(case["input"]), case["purpose"])
        check.equal("key " + case["purpose"], key.hex(), case["key"])
    for case in vectors["passwords"]:
        raw = phrase_key(case["typed"], case["salt"], case["username"])
        verifier = base64_text(hashlib.sha256(hkdf(raw, "login")).digest())
        check.equal("phrase key", raw.hex(), case["phrase"])
        check.equal("verifier", verifier, case["verifier"])
        check.equal("unlock", hkdf(raw, "unlock").hex(), case["unlock"])


def check_changes(check, title, key, text, label, record, fields):
    """Every field of the associated data counts."""
    check.equal(title + " opens", opens(key, text, associated(label, record, fields)) is None, False)
    for field in fields:
        changed = dict(record, **{field: "changed"})
        data = associated(label, changed, fields)
        check.equal(title + " with another " + field, opens(key, text, data), None)


def check_revisions(check, vectors):
    roots = vectors["roots"]
    index_key = hkdf(base64.b64decode(roots["index"]), "index")
    seal_keys = {s["key"]: hkdf(base64.b64decode(s["root"]), "seal") for s in roots["seals"]}
    for case in vectors["tags"]:
        check.equal("tag " + case["type"], tag(index_key, case["type"], case["value"]), case["tag"])
    for case in vectors["revisions"]:
        title, plain, revision = case["title"], case["plain"], case["revision"]
        kind = plain["kind"]
        source = plain["props"] if kind == "props" else plain
        header = compact_json({field: source[field] for field in HEADER_FIELDS[kind]})
        uid = plain.get("uid")
        expected = dict(
            revision,
            kind=kind,
            object=tag(index_key, "props", None) if kind == "props" else tag(index_key, "name", plain["name"]),
            uidTag=None if uid is None else tag(index_key, "uid", uid),
        )
        data = associated("altay/v1/revision", expected, REVISION_FIELDS)
        key = seal_keys[revision["key"]]
        plaintext = padded(header, plain.get("body", "").encode())
        expected["sealed"] = sealed(key, bytes.fromhex(case["nonce"]), data, plaintext)
        check.equal(title + ": associated data", data, case["associated"])
        check.equal(title + ": revision", expected, revision)
        check_changes(check, title, key, revision["sealed"], "altay/v1/revision", revision, REVISION_FIELDS)


def check_keyrings(check, vectors):
    for case in vectors["keyrings"]:
        title, record = case["title"], case["record"]
        raw = phrase_key(case["password"], case["salt"], case["keyring"]["username"])
        key = hkdf(raw, "unlock")
        verifier = base64_text(hashlib.sha256(hkdf(raw, "login")).digest())
        expected = dict(record, verifier=verifier)
        data = associated("altay/v1/keyring", expected, KEYRING_FIELDS)
        plaintext = padded(ordered_keyring(case["keyring"]), b"")
        expected["keyring"] = sealed(key, bytes.fromhex(case["nonce"]), data, plaintext)
        check.equal(title + ": associated data", data, case["associated"])
        check.equal(title + ": record", expected, record)
        check_changes(check, title, key, record["keyring"], "altay/v1/keyring", record, KEYRING_FIELDS)


def ordered_keyring(keyring):
    return compact_json({
        "account": keyring["account"],
        "username": keyring["username"],
        "collections": [
            {
                **{field: entry[field] for field in ["path", "id", "type", "access", "index"]},
                "seals": [{"key": s["key"], "root": s["root"]} for s in entry["seals"]],
            }
            for entry in keyring["collections"]
        ],
    })


def main():
    path = pathlib.Path(__file__).with_name("vectors.json")
    vectors = json.loads(path.read_text(encoding="utf-8"))
    check = Checker()
    for part in (check_text, check_keys, check_revisions, check_keyrings):
        part(check, vectors)
    for title in check.failed:
        print("different: " + title)
    print(f"{check.count - len(check.failed)} of {check.count} equal")
    return 1 if check.failed else 0


if __name__ == "__main__":
    sys.exit(main())
