"""HTTPS client for an independently administered, create-only receipt store."""

import httpx

from ..canonical_encoding import canonical_digest
from ..reasoning_receipts import verify_receipt


class ReceiptCustodian:
    """The store must enforce create-only access and durable retention."""

    def __init__(self, endpoint: str, token: str) -> None:
        url = httpx.URL(endpoint)
        if (url.scheme != "https" or not url.host or url.userinfo or url.query
                or url.fragment or not token.strip()):
            raise ValueError("Custodian requires a fixed HTTPS endpoint and credential")
        self._base = str(url).rstrip("/")
        self._auth = {"Authorization": "Bearer " + token}

    def _url(self, action_id: str) -> str:
        return self._base + "/" + canonical_digest({"actionId": action_id}) + ".json"

    def retain(self, action_id: str, receipt: dict) -> bool:
        response = httpx.put(
            self._url(action_id), headers={**self._auth, "If-None-Match": "*"},
            json=receipt, timeout=10, follow_redirects=False,
        )
        return response.status_code == 201

    def read_root(self, action_id: str) -> str:
        response = httpx.get(
            self._url(action_id), headers={**self._auth, "Cache-Control": "no-cache"},
            timeout=10, follow_redirects=False,
        )
        if response.status_code != 200:
            raise PermissionError("Custodian readback failed")
        receipt = response.json()
        if not verify_receipt(receipt).valid or receipt["claim"]["actionId"] != action_id:
            raise PermissionError("Invalid custodian receipt")
        return receipt["root"]
