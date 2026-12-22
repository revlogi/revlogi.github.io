---
title: "Programming Languages as Prompts?"
description: "Can the choice of programming language steer an LLM towards different abstractions?"
publishDate: "22 Dec 2026"
tags: [ai, pl]
---

Recently, while vibe coding [a small compiler](https://github.com/revlogi/minic) in C++, I asked GPT-6.3 Astra to implement a name resolver. I'd already had the same model prototype the idea in [an interpreter I'd written in Swift](https://github.com/revlogi/slox).

Both implementations worked. What caught my attention was how differently the model handled one fairly mundane task: entering and leaving a scope.

I liked the Swift version better.

## The problem

Consider the two variables named `i` in this program:

```c
int main() {
    int i = 0;

    if (true) {
        int i = 1;
        print i;
    }

    print i;
    return 0;
}
```

The inner `i` shadows the outer one. The first `print` refers to the inner `i`, and the second refers to the outer one.

In my compiler, I want to make that distinction explicit early on so that later passes don't have to figure it out again. The resolver assigns a unique identifier to each declaration and replaces each use of a name with the corresponding identifier. The result looks something like this:

```c
int main() {
    int #1 = 0;

    if (true) {
        int #2 = 1;
        print #2;
    }

    print #1;
    return 0;
}
```

A stack of scopes does the trick. Each scope maps names to identifiers. We push a fresh scope when we enter a block and pop it when we leave. To look up `i`, we search from the top of the stack down until we find a match.

## Two implementations

Here's how the model resolved a block in C++:

```cpp
pushScope();
resolveStatements(block);
popScope();
```

Pretty much what I just described. In Swift, though, it wrote a helper:

```swift
func withScope<T>(_ body: () -> T) -> T {
    scopes.append(Scope())
    defer { scopes.removeLast() }
    return body()
}
```

And used it like this:

```swift
withScope {
    resolveStatements(block)
}
```

My first thought was that I'd probably forget to call `popScope()` somewhere in the C++ version. With `withScope`, I couldn't. The `defer` takes care of it.

Of course, C++ has a perfectly good way to handle cleanup.

## Just use RAII?

I showed the model the Swift version and explicitly asked it to use RAII in C++. Here's what it came up with:

```cpp
{
    ScopeGuard guard(scopes);
    resolveStatements(block);
}
```

The guard pushes a scope in its constructor and pops it in its destructor. That takes care of my worry about forgetting to pop. So why did I still prefer the Swift version?

I think it comes down to how I read the call site. When I'm working on the resolver, I want to say, "Resolve these statements in a fresh lexical scope." `withScope` lets me say pretty much that. With `ScopeGuard`, I have to know what creating the guard does to `scopes` and how long the guard lives.

There's no reason I can't have both. In fact, the guard makes `withScope` easy to write in C++:

```cpp
template <typename F>
decltype(auto) withScope(F&& body) {
    ScopeGuard guard(scopes);
    return std::forward<F>(body)();
}
```

Now compare the C++ call site:

```cpp
withScope([&] {
    resolveStatements(block);
});
```

with the Swift one:

```swift
withScope {
    resolveStatements(block)
}
```

Apart from a little punctuation, they're almost identical. So why did the model come up with `withScope` on its own in Swift but stop at `ScopeGuard` in C++?

## What a language encourages you to express

There's a difference between what a language allows you to express and what it encourages you to express.

In Swift, trailing closure syntax makes `withScope` look a lot like a built-in control structure. The standard library uses the same convention in functions like `withExtendedLifetime`. In C++, if I asked a fellow programmer how to make sure I never forgot to pop a scope, I'd almost expect them to suggest RAII.

I wonder how much of that difference an LLM picks up from the code it's trained on. When I ask for C++, how much am I implicitly asking for the kinds of solutions C++ programmers tend to write?

This was hardly a controlled experiment. The two projects had different codebases, and even my follow-up request in C++ focused on cleanup. I did ask for RAII, after all.

## Programming languages as prompts?

The useful part of the Swift prototype turned out to be an idea I hadn't asked for. Once I'd seen `withScope`, translating it to C++ was the easy part.

That gives me an idea for the next time I'm stuck on a design. Even if I know I'm going to implement it in C++, I might ask the agent to sketch the API in Swift first. Or, if I'm trying to decide how to represent an expression in my compiler, I might ask what the data type would look like in Haskell.

I'd be curious to see which ideas I'd want to bring back to C++.

Perhaps choosing a programming language is itself a form of prompting.
