"""Get a temporary token for the AdminBot OpenReview connection dialog."""

from contextlib import closing
from getpass import getpass
from http.client import HTTPException, HTTPSConnection
import json
import sys


class OpenReviewSignInError(Exception):
    """An error message safe to display in the terminal."""


def post(path, data):
    # Use a fixed TLS endpoint and handle redirects as errors.
    with closing(HTTPSConnection("api2.openreview.net", timeout=20)) as connection:
        connection.request(
            "POST",
            path,
            json.dumps(data),
            {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "AdminBot-OpenReview-Setup/1.0",
            },
        )
        response = connection.getresponse()
        if response.status != 200:
            raise OpenReviewSignInError(f"OpenReview returned HTTP {response.status}.")
        body = json.loads(response.read(262_144))
        if not isinstance(body, dict):
            raise OpenReviewSignInError("OpenReview returned an unexpected response.")
        return body


def sign_in(username, password):
    result = post(
        "/login",
        {"id": username, "password": password, "expiresIn": 7 * 24 * 60 * 60},
    )
    if result.get("mfaPending"):
        supported = [name for name in result.get("mfaMethods", []) if name in ("totp", "emailOtp")]
        if not supported:
            raise OpenReviewSignInError("Use the official OpenReview Python client for passkey sign-in.")
        preferred = result.get("preferredMethod")
        method = preferred if preferred in supported else supported[0]
        challenge = {"mfaPendingToken": result["mfaPendingToken"], "method": method}
        if method == "emailOtp":
            post("/mfa/challenge", challenge)
            print("Check your email for the OpenReview verification code.")
        code = getpass("OpenReview verification code: ").strip()
        if not code:
            raise OpenReviewSignInError("Enter your OpenReview verification code.")
        result = post("/mfa/verify", {**challenge, "code": code})
    token = result.get("token")
    if not isinstance(token, str) or not token:
        raise OpenReviewSignInError("OpenReview did not return an API token.")
    return token


def main():
    if not sys.stdin.isatty():
        print("Run this command in an interactive terminal.", file=sys.stderr)
        return 1

    try:
        username = input("OpenReview email: ").strip()
        password = getpass("OpenReview password: ")
        if not username or not password:
            print("Enter your OpenReview email and password.", file=sys.stderr)
            return 1
        token = sign_in(username, password)
    except OpenReviewSignInError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, HTTPException, ValueError, KeyError, EOFError, KeyboardInterrupt):
        print("OpenReview sign-in could not complete.", file=sys.stderr)
        return 1

    print("Paste this token into AdminBot's Connect OpenReview API dialog:")
    print(token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
