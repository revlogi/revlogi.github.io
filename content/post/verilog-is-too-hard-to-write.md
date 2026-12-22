---
title: "Verilog is Too Hard to Write!"
description: "Why is it so hard to find a two-cycle delay in a Verilog adder? A detour through Chisel, left folds, and types."
publishDate: "28 November 2026"
tags: [pl]
---

Recently, I've been struggling with my [digital logic labs](https://github.com/revlogi/USTB-Digital-Logic-2026). Dealing with all the I/O is painful enough, and having to write Verilog certainly doesn't help.

What frustrates me most is that sometimes I have a perfectly clear picture of a circuit in my head, yet translating that picture into Verilog takes considerably more effort than designing the circuit itself.

Take a 4-stage pipelined adder, for example.

## Manual Structure, Manual Time

I want to add two 32-bit numbers, one byte at a time, starting with the least significant byte. Each stage adds a pair of bytes and passes its carry on to the next stage. Once the pipeline fills up, I get a new 32-bit sum every cycle.

Here's the Verilog implementation GPT and I came up with:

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

And here's the circuit:

![Four byte adders separated by three banks of registers](/pipelined-adder32-verilog.svg)

By the time I've written `byte2`, I know pretty much what `byte3` and `byte4` are going to look like. I'd rather not have to write them, especially if I might change my mind later and go with eight 4-bit adders instead.

Fair enough, Verilog has `generate`. But even if I never have to copy and paste another line of Verilog, there's still something about this implementation that bothers me.

How many cycles does `A[23:16]` have to wait before it gets added to `B[23:16]`?

Two. Where in the code did I say that?

I can find the addition easily enough. It uses `s2_a[23:16]`. To see how that byte got there, I have to go back to the `always` block and trace it through these two assignments:

```verilog
{s1_a, s1_b} <= {A[31:8], B[31:8]};
{s2_a, s2_b} <= {s1_a[31:16], s1_b[31:16]};
```

The `2` in `s2_a` gives it away, of course. I put it there myself. But I'd much rather write something like `delay(A[23:16], 2)` and use the result directly in the addition. I could write a parameterized delay module in Verilog, but then I'd have to instantiate it and give its output wire yet another name.

And while we're looking at the addition, what's with all those zeros?

```verilog
wire [8:0] byte1 = {1'b0, A[7:0]} + {1'b0, B[7:0]} + {8'b0, cin};
```

I get bit widths wrong often enough that I'd rather be explicit about keeping the carry. As it happens, I could leave out all that padding here. The 9-bit assignment target already gives the addition enough room for the carry.

So when I read `A[7:0] + B[7:0] + cin` and want to know whether it keeps the carry, I sometimes have to look to the left of the `=`. I'd like to be able to tell from the addition itself.

## Looking at the Circuit Differently

Let's go back to the diagram. There's a good reason I ended up with names like `s2_a`. If I draw a horizontal line across the pipeline at the second register bank and ask what I need to save there, the upper 16 bits of `A` are a perfectly sensible answer.

But a moment ago I was asking a different question. I wanted to know what happens to one particular byte of `A` on its way through the circuit.

What if I draw the lines vertically instead?

![The same adder grouped into columns, one for each pair of input bytes](/pipelined-adder32.jpg)

Follow `A[23:16]` down its column. It waits two cycles for the carry from the lower 16 bits. Then it gets added to the corresponding byte of `B` and the carry. Its eight bits of the sum wait one more cycle for the most significant byte to finish.

Now look at the least significant byte. It gets added right away, but its result has to wait three cycles. At the other end, the most significant byte waits all three cycles up front.

Every column has the same three cycles of delay. All that changes is where I put the adder.

Numbering the columns from zero, column `i` needs `i` registers before the addition on each input path and `stages - 1 - i` registers after it on the sum path. The carry travels sideways through one register to the next column.

That's the version of the circuit I'd like to write down.

## Describing the Circuit in Chisel

[Chisel](https://www.chisel-lang.org/) is a hardware description language embedded in Scala. A Chisel program is a Scala program that runs to construct a circuit. This step is called *elaboration*.

Here's how I'd get the third byte of `A` to its adder:

```scala
val aIn = ShiftRegister(io.a(23, 16), 2, 0.U(8.W), true.B)
```

There's the `2` I was looking for.

The last two arguments say that the registers reset to an 8-bit zero and shift on every cycle. I'll be doing that a lot, so let me give it a shorter name:

```scala
def delay(x: UInt, n: Int): UInt =
  ShiftRegister(x, n, 0.U(chunk.W), true.B)
```

Here `chunk` is the number of bits per column, eight in our case. Now I can write the whole column almost exactly as I described it:

```scala
val aIn = delay(io.a(hi, lo), i)
val bIn = delay(io.b(hi, lo), i)
val fullSum = (aIn +& bIn) + carry
val sumSlice = delay(fullSum(chunk - 1, 0), stages - 1 - i)
```

I particularly like the little `&` in `+&`. Adding two 8-bit numbers with `+&` gives me a 9-bit result. A plain `+` is enough for the incoming carry, since even `255 + 255 + 1` fits in 9 bits.

And since `delay(x, 0)` just gives me `x`, I don't have to treat the first and last columns specially when wiring up the data paths.

Here's the full adder:

```scala
import chisel3._
import chisel3.util.{Cat, ShiftRegister}

class PipelinedAdder(val width: Int = 32, val stages: Int = 4) extends Module {
  require(width > 0 && stages > 0 && width % stages == 0)
  val chunk = width / stages

  val io = IO(new Bundle {
    val a    = Input(UInt(width.W))
    val b    = Input(UInt(width.W))
    val cin  = Input(Bool())
    val sum  = Output(UInt(width.W))
    val cout = Output(Bool())
  })

  def delay(x: UInt, n: Int): UInt =
    ShiftRegister(x, n, 0.U(chunk.W), true.B)

  val sumSlices = new Array[UInt](stages)
  var carry: Bool = io.cin

  for (i <- 0 until stages) {
    val lo = i * chunk
    val hi = lo + chunk - 1

    val aIn = delay(io.a(hi, lo), i)
    val bIn = delay(io.b(hi, lo), i)
    val fullSum = (aIn +& bIn) + carry
    sumSlices(i) = delay(fullSum(chunk - 1, 0), stages - 1 - i)

    if (i < stages - 1) {
      carry = RegNext(fullSum(chunk), false.B)
    } else {
      io.cout := fullSum(chunk)
    }
  }

  io.sum := Cat(sumSlices.toSeq.reverse)
}
```

I could have drawn those vertical lines just as well while writing Verilog. What's nice about Chisel is that once I've spotted the pattern, I can wrap the register chain in a function and use its result wherever I'd use an ordinary signal.

## What Exactly Are We Folding?

There's one line in that loop I want to take a closer look at:

```scala
carry = RegNext(fullSum(chunk), false.B)
```

What exactly am I mutating here?

If I unroll the loop by hand, the first two iterations look roughly like this:

```scala
val carry0 = io.cin
val sum0   = (a0 +& b0) + carry0
val carry1 = RegNext(sum0(chunk), false.B)
val sum1   = (a1 +& b1) + carry1
val carry2 = RegNext(sum1(chunk), false.B)
```

Here `a0`, `b0`, `a1`, and `b1` are the inputs after their respective delays. When I get to `carry2`, `carry1` is still there, wired to the second adder. It's the Scala variable `carry` that used to refer to one signal and now refers to another.

In fact, if I wanted to pick up halfway through constructing the circuit, what would I need from the previous iterations? The sum slices I've built so far and the carry to feed into the next column.

That sounds suspiciously like the accumulator of a left fold.

```scala
val (sumSlices, cout) = (0 until stages).foldLeft((Vector.empty[UInt], io.cin)) {
  case ((slices, carry), i) =>
    val lo = i * chunk
    val hi = lo + chunk - 1

    val aIn = delay(io.a(hi, lo), i)
    val bIn = delay(io.b(hi, lo), i)
    val fullSum = (aIn +& bIn) + carry
    val sumSlice = delay(fullSum(chunk - 1, 0), stages - 1 - i)
    val nextCarry = if (i < stages - 1) RegNext(fullSum(chunk), false.B) else fullSum(chunk)

    (slices :+ sumSlice, nextCarry)
}

io.sum  := Cat(sumSlices.reverse)
io.cout := cout
```

I'm not sure I'd actually prefer this version to the `for` loop. But I find it amusing that one of the first things you learn to do with a fold is add up a list of numbers, and here I'm using one to build an adder.

The fold is over by the time the circuit performs its first addition.

## Can We Put Time into Types?

One last thing. Can you spot the bug here?

```scala
val aIn = delay(io.a(hi, lo), i)
val bIn = delay(io.b(hi, lo), i + 1)
val fullSum = (aIn +& bIn) + carry
```

Both inputs have the right width. The addition still keeps the carry. But if I feed the pipeline a new pair of numbers every cycle, I'm now adding a byte of `A` to a byte of `B` from the *previous* pair.

Wouldn't it be nice if that were a type error?

Suppose `Signal t a` were a signal carrying values of type `a`, delayed by `t` cycles relative to a common input. In something vaguely resembling Haskell, I could give a one-cycle delay and a widening addition the following types:

```haskell
delay1 :: Signal t a -> Signal (t + 1) a

add :: Signal t (UInt n)
    -> Signal t (UInt n)
    -> Signal t (UInt (n + 1))
```

The two occurrences of `t` in the arguments to `add` would rule out my off-by-one mistake. And to put all the sum slices back together, I'd want the type checker to see that they arrive at the same time. That would mean proving, for every column `i`, that `i + (stages - 1 - i)` is just `stages - 1`.

I started out wanting to write a `2` somewhere. Now I want the compiler to check that it's the right `2`.

Anyway, my digital logic labs still require Verilog.

Technically, Chisel can generate Verilog, so I *could* just submit the generated code. I'm not sure my TA would appreciate that, though.

Back to `s1_a` and `s2_a` it is.
