import os
import unittest
from unittest.mock import patch

from model_providers.Base import BaseModelProvider


class BaseModelProviderTests(unittest.TestCase):
    def test_supports_both_configured_model_sizes(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(
                BaseModelProvider("0.6B").getModel(),
                "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
            )
            self.assertEqual(
                BaseModelProvider("1.7B").getModel(),
                "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
            )

    def test_environment_model_path_overrides_default(self):
        with patch.dict(os.environ, {"QWEN_TTS_BASE_MODEL": "D:/models/qwen-base"}):
            self.assertEqual(BaseModelProvider("0.6B").getModel(), "D:/models/qwen-base")

    def test_rejects_unsupported_model_size(self):
        with self.assertRaises(ValueError):
            BaseModelProvider("3B")


if __name__ == "__main__":
    unittest.main()
