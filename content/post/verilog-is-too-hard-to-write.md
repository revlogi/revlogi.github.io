---
title: "Verilog is Too Hard to Write!"
description: "Using a 4-stage pipelined adder to compare Verilog and Chisel from a PL perspective"
publishDate: "28 November 2026"
tags: [pl]
---

Recently, I've been struggling with my [digital logic labs](https://github.com/revlogi/USTB-Digital-Logic-2026). Dealing with a bunch of IO stuff is already painful, and writing in a language called Verilog just adds to the pain.

From a [PL](https://en.wikipedia.org/wiki/Programming_language_theory) perspective, I think the main problem here is that the abstraction Verilog provides is too low-level.

## Manual Structure, Manual Time

Let's take a 4-stage pipelined adder as an example:

```verilog
module pipelined_adder32 (
    input  wire        clk,
    input  wire        rst_n,
    input  wire [31:0] A,
    input  wire [31:0] B,
    input  wire        cin,
    output wire [31:0] SUM,
    output wire        cout
);
    reg [7:0] s1_sum;
    reg       s1_carry;
    reg [31:8] s1_a, s1_b;

    reg [15:0] s2_sum;
    reg        s2_carry;
    reg [31:16] s2_a, s2_b;

    reg [23:0] s3_sum;
    reg        s3_carry;
    reg [31:24] s3_a, s3_b;

    // Nine bits preserve the carry out of each byte
    wire [8:0] byte1 = {1'b0, A[7:0]} + {1'b0, B[7:0]} + {8'b0, cin};
    wire [8:0] byte2 = {1'b0, s1_a[15:8]} + {1'b0, s1_b[15:8]} + {8'b0, s1_carry};
    wire [8:0] byte3 = {1'b0, s2_a[23:16]} + {1'b0, s2_b[23:16]} + {8'b0, s2_carry};
    wire [8:0] byte4 = {1'b0, s3_a[31:24]} + {1'b0, s3_b[31:24]} + {8'b0, s3_carry};

    // Each bank captures the partial sum, carry, and unused bytes together
    always @(posedge clk) begin
        if (!rst_n) begin
            {s1_carry, s1_sum} <= 9'b0;
            {s2_carry, s2_sum} <= 17'b0;
            {s3_carry, s3_sum} <= 25'b0;
            {s1_a, s1_b} <= 48'b0;
            {s2_a, s2_b} <= 32'b0;
            {s3_a, s3_b} <= 16'b0;
        end else begin
            {s1_carry, s1_sum} <= byte1;
            {s1_a, s1_b} <= {A[31:8], B[31:8]};

            {s2_carry, s2_sum} <= {byte2, s1_sum};
            {s2_a, s2_b} <= {s1_a[31:16], s1_b[31:16]};

            {s3_carry, s3_sum} <= {byte3, s2_sum};
            {s3_a, s3_b} <= {s2_a[31:24], s2_b[31:24]};
        end
    end

    // Stage 4 is combinational; the low 24 bits come from the same R3 entry
    assign {cout, SUM} = {byte4, s3_sum};
endmodule

```

The code above is the best way I (and GPT) can come up with to implement this adder in Verilog.

Basically, what it does is store the data needed for the next stage (`s1_*`, `s2_*`, `s3_*`) and pass the carry bit forward.

![hardware implementation](/pipelined-adder32-verilog.svg)

Looking closely at this code, a few things make Verilog painful to write:

1. **Repetition and poor extensibility.** All four stages are copy-pasted by hand, leaving a lot of boilerplate. Worse, it isn't extensible: if we want an 8-stage adder instead, we either have to rewrite the module from scratch or fight Verilog's clunky `generate` blocks, which is exhausting.

2. **No abstraction over time.** Time is a first-class dimension in hardware. Conceptually, "delay `A[23:16]` by 2 cycles" is a single idea describing how data moves across clock cycles. In Verilog, though, we have to manually thread it through `s1_a` and `s2_a` inside a flat `always` block, which is neither intuitive nor pleasant to write. Once a design gets complex, you end up juggling a pile of intermediate wires and registers that are hard to write and even harder to read.

3. **Weak typing.** Another mistake I make all the time is getting a bit-vector width wrong. While Verilog does track vector widths, the language itself silently truncates or zero-extends rather than treating them as type errors. On top of that, when everything is just a `reg` or `wire`, it's hard to tell what each signal is actually for.

Fortunately, higher-level HDLs give us much better tools for these problems. Next, let's look at how Chisel makes hardware generation more composable and functional.

## Abstracting Structures

No matter what language we choose, the final goal is still to describe hardware—so let's start from the circuit itself and see how we can describe the structure more cleanly.

First, let's cut those horizontal registers vertically along the 4 byte lanes. We end up with the exact same physical flip-flops, just regrouped into 4 vertical columns:

![column view of the pipelined adder](/pipelined-adder32.jpg)

Once we view the diagram by column, every column `i` (`0..3`) follows the exact same 4-part recipe:

1. **Top (input delay):** Take byte `i` of `A` and `B`, and pass each through `i` registers.
2. **Middle (adder):** Add those two delayed bytes together with the incoming carry.
3. **Right (carry chain):** Pass the carry-out bit through 1 register to the next column (or straight to `cout` on the last column).
4. **Bottom (output delay):** Pass the 8-bit sum through `stages - 1 - i` registers.

Chisel is an HDL embedded in [Scala](https://www.scala-lang.org): you write a regular Scala program that runs at compile (elaboration) time to wire up the circuit. To translate our 4-part recipe into Chisel, we only need four building blocks:

- **Module I/O (`IO(new Bundle { ... })`, `.W`, `:=`):** Instead of Verilog's flat port list, Chisel groups inputs and outputs into a typed `Bundle`. `.W` turns a Scala `Int` into a hardware bit-width (e.g., `UInt(width.W)`), and `:=` wires a signal to a port. Every `Module` also gets an implicit clock and reset, so we don't even have to write `clk` or `rst_n`.
- **Delay chains (`ShiftRegister(in, n, init, en)`, `.U`, `.B`):** Chains `n` flip-flops in series, initialized to `init` on reset and shifted whenever `en` is high. Here `0.U(chunk.W)` is a `chunk`-bit unsigned zero, and `true.B` is a hardware boolean `true`. When `n == 0`, `ShiftRegister` inserts no registers at all—just a plain wire.
- **Width-preserving addition (`+&`):** Plain `+` in Chisel keeps the operand width and drops the carry. `aIn +& bIn` widens the sum by 1 bit (from 8 bits to 9), replacing Verilog's manual `{1'b0, ...}` zero-padding.
- **Single-cycle register (`RegNext(sig, init)`):** Inserts one flip-flop reset to `init` (here `false.B`).

With those pieces, the code practically writes itself:

- "Do this for columns `0..3`" → `for (i <- 0 until stages)`
- "Pass through `n` registers in a row" → `ShiftRegister(sig, n, 0.U(chunk.W), true.B)`
- "Feed carry-out to the next column" → keep a Scala handle `var carry = io.cin`, and at the end of each iteration reassign `carry = RegNext(fullSum(chunk), false.B)` so column `i + 1` wires to the output of that flip-flop.
- "Combine the 4 bottom outputs into `SUM`" → collect each column's output wire in `sumSlices(i)`, then stitch them together with `Cat(sumSlices.toSeq.reverse)`.

Putting it all together:

```scala
import chisel3._
import chisel3.util.{Cat, ShiftRegister}

class PipelinedAdder(val width: Int = 32, val stages: Int = 4) extends Module {
  require(width % stages == 0, "width must be divisible by stages")
  val chunk = width / stages

  val io = IO(new Bundle {
    val a    = Input(UInt(width.W))
    val b    = Input(UInt(width.W))
    val cin  = Input(Bool())
    val sum  = Output(UInt(width.W))
    val cout = Output(Bool())
  })

  val sumSlices = new Array[UInt](stages)
  var carry: Bool = io.cin

  for (i <- 0 until stages) {
    val lo = i * chunk
    val hi = lo + chunk - 1

    val aIn = ShiftRegister(io.a(hi, lo), i, 0.U(chunk.W), true.B)
    val bIn = ShiftRegister(io.b(hi, lo), i, 0.U(chunk.W), true.B)

    val fullSum = (aIn +& bIn) + carry
    sumSlices(i) = ShiftRegister(fullSum(chunk - 1, 0), stages - 1 - i, 0.U(chunk.W), true.B)

    if (i < stages - 1) {
      carry = RegNext(fullSum(chunk), false.B)
    } else {
      io.cout := fullSum(chunk)
    }
  }

  io.sum := Cat(sumSlices.toSeq.reverse)
}
```

Looking back at the problems Verilog had in the previous section, we can see how Chisel addresses each of them:

1. **Extensibility via classes:** Now we can pass whatever `width` and `stages` we want without modifying the module.

2. **Time abstraction via `ShiftRegister`:** Delaying a signal across clock cycles is now a single composable expression instead of manually threaded registers.

3. **Stronger typing:** Distinct types like `UInt` and `Bool` make it much clearer what each signal represents—and catch width and type mistakes at compile time.

Pretty neat, right?

## Becoming Functional Hardware

But why is this vertical perspective better than the horizontal one? From a PL perspective, this actually points to something pretty deep.

Looking back at how we modeled the hardware, the horizontal version views everything in terms of **time**. We describe what needs to happen on each clock tick, which stems directly from Verilog's `always @(posedge clk)` syntax.

On the other hand, the vertical version views everything in terms of **data**. Instead of slicing the circuit by clock cycle, we follow each byte slice as a piece of data flowing through a sequence of transformations.

This reflects two classic ways of thinking about constructing software (or hardware):

- **Imperative / procedural thinking:** Organizing code around step-by-step state updates, as in most C-family languages.
- **Functional / dataflow thinking:** Organizing code around how values are transformed, as in functional languages like Haskell and OCaml. More and more modern languages (Rust, Swift, etc.) have adopted these ideas too.

Even though our Chisel snippet already leans in this direction, it still uses an imperative `for` loop and a mutable `var carry` at elaboration time to wire the columns together. We can also write it in a purely functional way:

```scala
val (sumSlices, cout) = (0 until stages).foldLeft((Vector.empty[UInt], io.cin)) {
  case ((slices, carry), i) =>
    val lo = i * chunk
    val hi = lo + chunk - 1

    val aIn = ShiftRegister(io.a(hi, lo), i, 0.U(chunk.W), true.B)
    val bIn = ShiftRegister(io.b(hi, lo), i, 0.U(chunk.W), true.B)

    val fullSum   = (aIn +& bIn) + carry
    val sumSlice  = ShiftRegister(fullSum(chunk - 1, 0), stages - 1 - i, 0.U(chunk.W), true.B)
    val nextCarry = if (i < stages - 1) RegNext(fullSum(chunk), false.B) else fullSum(chunk)

    (slices :+ sumSlice, nextCarry)
}

io.sum  := Cat(sumSlices.reverse)
io.cout := cout
```

No `var`, no mutable array, the carry chain is literally just a `foldLeft` over the stages, generating the exact same circuit. Don't worry, I'll stop here before I try to refactor the carry bit into `State` monad (Actually, I also don't know how to do this XD").

Too bad my digital logic labs still require Verilog. Technically Chisel compiles to Verilog, so I _could_ submit its output—though I'm pretty sure my TA does not want to grade machine-generated Verilog. Back to writing `s1_a` and `s2_a` by hand it is.
