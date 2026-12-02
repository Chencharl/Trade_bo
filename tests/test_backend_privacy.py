import io
import json
import unittest
from urllib.error import URLError
from unittest.mock import patch
from backend import data
from backend.server import Handler


class ProviderPrivacyTest(unittest.TestCase):
    def test_provider_key_stays_out_of_errors_and_cache(self):
        sentinel = "unit-" + "private-fixture"
        with (
            patch.object(data, "_CACHE", {}),
            patch.object(data, "_wait_for_provider_slot"),
        ):
            for response in ({"Information": sentinel}, {"result": sentinel}):
                with patch.object(
                    data._provider,
                    "open",
                    return_value=io.BytesIO(json.dumps(response).encode()),
                ):
                    with self.assertRaises(RuntimeError) as e:
                        data._query("OVERVIEW", "SPY", sentinel, 1)
                    self.assertNotIn(sentinel, str(e.exception))
                    self.assertFalse(data._CACHE)
            with patch.object(data._provider, "open", side_effect=URLError(sentinel)):
                with self.assertRaises(RuntimeError) as e:
                    data._query("OVERVIEW", "SPY", sentinel, 1)
                self.assertTrue(e.exception.__suppress_context__)
                self.assertNotIn(sentinel, str(e.exception))

    def test_authenticated_provider_requests_do_not_follow_redirects(self):
        self.assertIsNone(
            data._NoProviderRedirect().redirect_request(
                None, None, 302, "", {}, "https://example.org/"
            )
        )

    def test_local_api_host_and_origin(self):
        handler = object.__new__(Handler)
        for host, origin, ok in (
            ("localhost:5173", "http://127.0.0.1:5173", True),
            ("[::1]:8765", None, True),
            ("example.org", None, False),
            ("localhost", "https://example.org", False),
            ("localhost", "null", False),
        ):
            handler.headers = {"Host": host}
            if origin is not None:
                handler.headers["Origin"] = origin
            self.assertEqual(handler.local_api_request(), ok)
