# SPDX-License-Identifier: Apache-2.0
"""Executable FP32 ONNX graphs for the six benchmark-cuda-graph fixtures."""
from onnx import TensorProto, checker, helper, save


def write_model(op, path):
    nodes = []
    constants = []

    def node(kind, inputs, output, **attributes):
        nodes.append(helper.make_node(kind, inputs, [output], **attributes))
        return output

    def const(name, value, dtype=TensorProto.INT64):
        constants.append(helper.make_tensor(name, dtype, [len(value)], value))
        return name

    if op == "encode":
        inputs = {"input": ["B", "I"], "projection": ["I", "H"], "bias": ["H"]}
        shape = ["B", "H"]
        node("MatMul", ["input", "projection"], "projection_out")
        node("Add", ["projection_out", "bias"], "x")
        node("Sigmoid", ["x"], "activation")
        node("Mul", ["x", "activation"], "output")
    elif op == "cosineRecall":
        inputs = {"bank": ["B", "D"], "query": ["D"]}
        shape = ["B"]
        node("MatMul", ["bank", "query"], "output")
    elif op == "holographicUpdate":
        inputs = {"state": ["D", "D"], "left": ["D"], "right": ["D"], "gain": [1]}
        shape = ["D", "D"]
        node("Unsqueeze", ["left", const("axis1", [1])], "column")
        node("Mul", ["column", "right"], "outer")
        node("Mul", ["outer", "gain"], "delta")
        node("Add", ["state", "delta"], "output")
    elif op == "evolveScore":
        inputs = {"phenotype": ["P", "T"], "reference": ["T"], "weights": ["T"]}
        shape = ["P"]
        node("Sub", ["phenotype", "reference"], "delta")
        node("Mul", ["delta", "delta"], "squared")
        node("MatMul", ["squared", "weights"], "sum")
        node("Neg", ["sum"], "output")
    elif op == "homeostasis":
        inputs = {"state": ["D"], "drive": ["D"], "setpoint": ["D"], "decay": [1], "bound": [1]}
        shape = ["D"]
        node("Mul", ["state", "decay"], "old")
        node("Sub", [const("one", [1], TensorProto.FLOAT), "decay"], "complement")
        node("Mul", ["complement", "setpoint"], "target")
        node("Add", ["old", "target"], "adjusted")
        node("Add", ["adjusted", "drive"], "driven")
        node("Neg", ["bound"], "lower")
        node("Max", ["driven", "lower"], "floored")
        node("Min", ["floored", "bound"], "output")
    elif op == "graphAggregate":
        inputs = {"rowPtr": ["R"], "colIdx": ["E"], "weights": ["E"], "input": ["N"]}
        shape = ["N"]
        node("Gather", ["input", "colIdx"], "values")
        node("Mul", ["weights", "values"], "weighted")
        # Subtract adjacent CSR prefix sums. Accumulate in FP64 to avoid
        # cancellation across long graphs, then restore the FP32 contract.
        node("Cast", ["weighted"], "edges", to=TensorProto.DOUBLE)
        node("CumSum", ["edges", const("axis0", [0])], "sums")
        node("Concat", [const("zero64", [0], TensorProto.DOUBLE), "sums"], "prefix", axis=0)
        node("Gather", ["prefix", "rowPtr"], "offsets")
        start = const("start", [0])
        one = const("one", [1])
        end = const("end", [2**63 - 1])
        for source in ["offsets", "rowPtr"]:
            node("Slice", [source, one, end], source + "_end")
            node("Slice", [source, start, const(source + "_last", [-1])], source + "_start")
            node("Sub", [source + "_end", source + "_start"], source + "_diff")
        node("Max", ["rowPtr_diff", const("min_degree", [1], TensorProto.INT32)], "degree")
        node("Cast", ["degree"], "degree64", to=TensorProto.DOUBLE)
        node("Div", ["offsets_diff", "degree64"], "means")
        node("Cast", ["means"], "output", to=TensorProto.FLOAT)
    else:
        raise ValueError(f"Unknown benchmark operation: {op}")

    values = [
        helper.make_tensor_value_info(name, TensorProto.INT32 if name in {"rowPtr", "colIdx"}
                                      else TensorProto.FLOAT, dims)
        for name, dims in inputs.items()
    ]
    out = helper.make_tensor_value_info("output", TensorProto.FLOAT, shape)
    graph = helper.make_graph(nodes, op, values, [out], constants)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=9)
    checker.check_model(model)
    save(model, path)
