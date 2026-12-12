"""Optional CPU-only fixture. Reads a synthetic batch from stdin and loads local ONNX weights."""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
model = ort.InferenceSession(str(root / "model_quantized.onnx"), providers=["CPUExecutionProvider"])


def embed(item):
    text = item["text"]
    if item["kind"] == "query":
        text = "为这个句子生成表示以用于检索相关文章：" + text
    tokens = tokenizer.encode(text)
    inputs = {"input_ids": tokens.ids, "attention_mask": tokens.attention_mask, "token_type_ids": tokens.type_ids}
    if len(tokens.ids) > 512:
        raise ValueError("Fixture exceeds the model input window")
    outputs = model.run(None, {key: np.asarray([value], dtype=np.int64) for key, value in inputs.items()})
    cls = outputs[0][0, 0]
    return (cls / np.linalg.norm(cls)).tolist()


json.dump([embed(item) for item in json.load(sys.stdin)], sys.stdout, allow_nan=False)
