# Plan: better language checks for the review prompt

Status: approved by the user's request of 2026-12-21. WP-LC1 is built with prompt 2.11. It also has the three corrections of wrong lines: C++ `atomics`, C++ `windows`, and C# `structs`. WP-LC2 is built. The hidden variant `lists2` was measured on 2026-12-25 and is inconclusive in both sets, with fewer bugs found in each (docs/eval/results.md). No case has C. WP-LC3 waits for the decision of the user.

## Answer

- **Rust gets nothing today.** `.rs` is not in `EXT` (`languages.ts:117-129`), so a Rust-only PR gets no list. TypeScript has no list either.
- **Recommendation: option (b), in two steps.**
  1. Add the Rust list as a default with prompt 2.11, before the control starts. Prompts for non-Rust changes keep the same bytes.
  2. Put the reviewed C++, C, Python and C# lists in a hidden variant, `lists2`, measured beside that control.
- **Three existing lines state something wrong:** C++ `atomics`, C++ `windows` and C# `structs`. C++ `move` overstates.
- **Three are out of date or overlap compiler and analyzer warnings:** Python `finally`, C# `queries` and C# `equality`.
- **C# protection gap:** only `races` of the C# categories is in the never-hidden classes (`review.ts:348-353`). A refuted C# dispose or lost-task finding gets hidden, unless its category or module names a protected class. The new names fix this.
- **The eval can catch harm but cannot prove a gain.** Its smallest detectable effect is about 9 to 12 points, and this change will not move recall that much.

## 1. Coverage today

| Change | Lists sent |
|---|---|
| `.cpp` and similar, `.h` | C++ (a `.h` file always counts as C++) |
| `.c` | C |
| `.py`, `.pyi`, `.pyw` | Python |
| `.cs`, `.csx` | C# |
| Rust with C++ FFI | C++ only |
| `.rs`, `.ts`, or only `Cargo.toml` | none |

- After step 1, a mixed PR gets the C++ and Rust lists, about 5,820 characters. The Rust `abi` line tells Claude to open the C++ header.
- rl-reviewer gets every list of the PR, whatever paths it was given (`jobs.ts:1761`, `3048`).

## 2. Rust list (paste after `csharp`, plus `".rs": "rust"` in `EXT`)

It passes the repo's rules: item form, at most 20 words per sentence, unique categories, 1 to 3 skips.

```ts
  rust: {
    title: "Rust",
    items: [
      "memory: Check each unsafe block against the safety rules of the functions that it calls. Safe code in the same module can break them too. While a &mut is live, only pointers made from it may touch its data. [major]",
      "unwind: Check unsafe code that calls a closure or trait method of the caller while a value is half moved. A panic there can drop the value twice. [major]",
      "races: Check each unsafe impl of Send or Sync against its fields and the bounds on its type parameters. Relaxed order must not publish other data. [major]",
      "abi: Compare each extern declaration, callback, and repr(C) type with the C or C++ header. The compiler cannot check that they match. [major]",
      "ffi: Check values from C before they become a Rust enum, bool, reference, or slice. An unknown enum value is undefined behavior. from_raw_parts needs a non-null pointer, also for length 0. [major]",
      "ownership: Check that each into_raw gets exactly one from_raw, and that the module that allocated memory also frees it. Struct fields drop in declaration order, so a handle must come before its context. [major]",
      "panics: Check for unwrap, expect, indexing, division, and slice ranges that outside input can make panic. A panic out of an extern C function aborts the process. [major]",
      "integers: By default, a release build wraps on overflow. An as cast to a smaller integer drops bits without an error. Check sizes, offsets, and counts that come from input. [major]",
      "bounds: Check each length and count from input before a slice or an allocation uses it. chunks_exact skips the remainder, and zip stops at the shorter side. [major]",
      "errors: Check for let _ =, ok(), and unwrap_or_default that hide an error and go on with a wrong result. A BufWriter that drops without flush hides write errors. [major]",
      "async-tasks: A dropped future stops at its last await. With select!, timeout, or abort, check for half-done state and for bytes that read_exact or write_all lose. A dropped JoinHandle loses the error of its task. [major]",
      "locks: A guard made in the head of a match or if let lives through the body. Check for a second lock there. let _ = drops a permit or other guard at once. [major]",
      "packaging: A Cargo feature must only add, because one build joins the features of all users. For a published crate, a new enum variant without non_exhaustive, a required trait method, or a lost Send breaks users. [major]",
      "unsafe-calls: Path::join drops the base when its argument is absolute. Check paths from outside input. [major]",
    ],
    skip: [
      "an unwrap in a test, or on a Mutex lock where it passes on the panic of another thread",
      "a missing SAFETY comment on an unsafe block that is correct",
      "a clone or an Arc that changes no behavior",
    ],
  },
```

**Sources (all checked; doc.rust-lang.org unless noted)**

| Line | Source |
|---|---|
| memory | `/reference/behavior-considered-undefined.html`, `/nomicon/working-with-unsafe.html` |
| unwind | `/nomicon/exception-safety.html`, https://github.com/sslab-gatech/Rudra |
| races | Rudra README (missing `T` bounds), `/nomicon/send-and-sync.html`; the Relaxed rule from cppreference `memory_order` |
| abi, panics | `/nomicon/ffi.html` |
| ffi | the undefined behavior page, `/std/slice/fn.from_raw_parts.html` |
| ownership | `/std/boxed/struct.Box.html`, `/std/ffi/struct.CString.html`, `/reference/destructors.html` |
| integers | `/reference/expressions/operator-expr.html`, `/cargo/reference/profiles.html` |
| bounds | `/std/vec/struct.Vec.html`, `/std/primitive.slice.html`, `/std/iter/trait.Iterator.html` |
| errors | `/std/io/struct.BufWriter.html` |
| async-tasks | https://docs.rs/tokio/latest/tokio/macro.select.html, `.../task/struct.JoinHandle.html` |
| locks | `/reference/destructors.html`; the `let _` part is inferred from the rustc lint text |
| packaging | `/cargo/reference/features.html`, `/cargo/reference/semver.html`; lost `Send` from cargo-semver-checks `auto_trait_impl_removed` |
| unsafe-calls | `/std/path/struct.PathBuf.html` |

**Left out, because rustc or clippy reports it by default (checked):**
- a std guard or `RefCell` borrow held across await
- `let _ = mutex.lock()`
- a temporary `CString::as_ptr`
- `static mut` references
- a cast of `&T` to `&mut T`

`cast_possible_truncation` is pedantic, so the `as` line stays.

## 3. Reviewed lists (exact text for `lists2`)

**C++**
```ts
"lifetime: Check that no reference, pointer, iterator, string_view, span, or capture outlives its object. Check container changes, temporaries, lambdas that run later, and reference parameters of coroutines. [major]",
"ownership: Check that each resource has one owner that frees it on every path, also on a throw. A class that owns a resource defines or deletes copy and move. [major]",
"exceptions: Check that a throw leaves each object valid. A throw out of a destructor, a noexcept function, or a thread function ends the process. [major]",
"ub: Check for out-of-bounds access, null dereference, signed overflow, uninitialized reads, bad casts, and aliasing breaks. A sort or map comparator must return false for equal items. [major]",
"integers: Check signed and unsigned mixes, narrowing, and overflow in size or index math. On Windows, long is 32 bits. [major]",
"move: Check code that relies on the value of a moved-from object. A moved-from smart pointer is null. Most other standard types hold an unspecified value. [major]",
"inheritance: Check for object slicing and a delete through a base without a virtual destructor. A virtual call in a constructor or destructor does not reach the derived class. [major]",
"atomics: Relaxed order is correct for a plain counter. An atomic that publishes other data needs a release store and an acquire load. [major]",
"locks: The state of a condition wait must change under its mutex, also when it is atomic. Else a wakeup gets lost. Hold no lock across a co_await. [major]",
"threads: A std::thread that is joinable at its destructor ends the process. Check that a thread or callback ends before the members that it uses. [major]",
"abi: When a header or an exported type changes, Grep its users. Layout, virtual functions, inline code, and default arguments are compiled into each caller. Free memory in the module that allocated it. [major]",
"overloads: Check that a new overload, template, or converting constructor takes no existing call by accident. A const char* converts to bool before std::string. [minor]",
"windows: Check each handle against its failure value, INVALID_HANDLE_VALUE or NULL. Use its own close function on every path. Read GetLastError at once after the failed call. [major]",
"unsafe-calls: The / operator of std::filesystem::path drops the left side when the right side is absolute. Check paths from outside input. [major]",
// skip
"a raw pointer or reference that owns nothing, as a request for a smart pointer",
"a temporary in the header of a range-based for in C++23 or later, which lives until the loop ends",
"a missing const, noexcept, override, or [[nodiscard]] that changes no behavior",
```

| Old line | Verdict | Reason |
|---|---|---|
| lifetime | reword | Adds coroutine parameters (checked: cppreference `coroutines`, Core Guidelines CP.53). |
| ownership, copy | merge | One rule. |
| exceptions | reword | "Moves must not throw" is a guideline and conflicts with the noexcept skip. `std::terminate` is the fact (checked: `destructor`, `noexcept_spec`, `thread`). |
| ub | reword | Adds the comparator rule (checked: `named_req/Compare`). |
| integers | reword | The finder rules already ask for a trigger. |
| iterators | merge into lifetime | Same defect. |
| move | reword | Moved-from standard objects are valid but unspecified (checked: `utility/move`). `shared_ptr` is empty (checked); `unique_ptr` null is my judgment. |
| inheritance | reword | GCC `-Wall` covers part of it; MSVC's defaults are not checked. Adds virtual calls (Core Guidelines C.82). |
| races | drop | The default "Threads and races" check has the same text (`catalog.ts:940`). |
| atomics | **reword, wrong** | A relaxed counter needs no pair (checked: `memory_order`). The old line invites false findings in a protected class. |
| locks | reword | Duplicates `catalog.ts:941`. The new fact is checked (`condition_variable`, CP.52). |
| threads | reword | "Joins on every path" is wrong for a detached thread. A `jthread` joins itself (checked: `~thread`, `~jthread`). |
| abi | reword | Names what a rebuild misses (judgment). |
| templates | reword as overloads | Too vague. The bool conversion is checked (`overload_resolution`). |
| const | drop | Noise; it moves to the skip list. |
| windows | **reword, wrong** | CloseHandle is not for every handle, for example FindFirstFile (checked: MS Learn `closehandle`). |
| windows-types | merge into integers, abi | The module-free rule is checked (MS Learn, CRT objects across DLL boundaries). |
| skip: raw pointer | keep | |
| skip: cheap value | drop | `SKIP_COMMON` covers speed-ups. |
| skip: noexcept | reword | Takes over `const`. The new range-for skip is checked (`range-for`). |

**C**
```ts
"memory: Check that each allocation has a null check and one free on every path. Check for use after free. On failure, p = realloc(p, n) leaks the old block. [major]",
"bounds: Check each index and copy length against the buffer size, and size math before malloc for overflow. Check a VLA with a size from outside input. [major]",
"strings: Check strcpy, strcat, and sprintf for overflow. strncpy adds no terminator when the source is too long. Check the result of snprintf for truncation. [major]",
"conversions: Check signed and unsigned mixes, and integer promotion that changes a result. A negative char is a wrong index and an invalid argument of isalpha. Check for casts that break alignment or aliasing. [major]",
"errors: Check each return value where an ignored failure gives a wrong result, also a short read or write. Read errno at once after the failed call. [major]",
"races: A signal handler may call only async-signal-safe functions. It may share only volatile sig_atomic_t and lock-free atomic objects. [major]",
"format: Check for outside input that the code passes as the format string of printf or a similar function. [blocker]",
"macros: Check for a macro that evaluates an argument with side effects twice, or that lacks parentheses that a caller needs. [major]",
"padding: Check a whole struct that goes to a file or the network. Its padding can hold old memory, and its layout differs between builds. [major]",
// skip: both lines unchanged
```

| Old line | Verdict | Reason |
|---|---|---|
| memory | reword | Adds the `realloc` leak (checked: cppreference `realloc`). |
| bounds | reword | Takes the malloc math from `integers`. |
| strings | reword | `gets` left the standard in C11 (judgment). The strncpy fact is checked. |
| integers, pointers | merge | Becomes `conversions`, `bounds` and `memory`. The isalpha fact is checked. |
| errors | reword | "Each return value" is noise. Short reads are checked (POSIX `read`). |
| races | reword | The first half duplicates the module. The handler rule is checked (C `signal`, POSIX 2.4). |
| format | keep | |
| macros | reword | "Parentheses around each argument" is style. |
| both skips | keep | |

`padding` is new. The layout part is checked (CWE-188); the memory leak is my judgment.

**Python**
```ts
"defaults: Calls share a mutable default argument, and instances share a mutable class attribute. A function made in a loop sees the last value of the loop variable. [major]",
"exceptions: Check for a broad except that hides an error and goes on with a wrong result. A bare except also stops CancelledError and KeyboardInterrupt. [major]",
"resources: Check that each file, socket, lock, and connection closes on every path. [minor]",
"none: Check for a use of None without a check, such as from dict.get, re.match, or a JSON field. [major]",
"async-tasks: Check for a blocking call in a coroutine, such as time.sleep, requests, or subprocess.run. Check for a coroutine that nobody awaits, a task with no kept reference, and state that changes across an await. [major]",
"iteration: Check for a change to a list, dict, or set during iteration over it. Check for an iterator that code reads twice. zip without strict=True drops the rest of the longer input. [major]",
"threads: A read-modify-write step on shared state is not atomic, with or without the GIL. [major]",
"processes: Popen.wait with stdout=PIPE can deadlock. From Python 3.14, multiprocessing does not fork by default, so a child does not get changed globals. [major]",
"packaging: Check that each new import has a declared dependency. Check version bounds and moved modules that can break users. [major]",
"injection: Check outside input in SQL text, a shell=True or os.system command, eval, or exec. Use query parameters and a list of arguments. [blocker]",
"deserialization: Check pickle, marshal, shelve, and yaml.load without a safe loader on outside data. joblib.load, pandas.read_pickle, and numpy.load with allow_pickle also run pickle. [blocker]",
"unsafe-calls: Check tempfile.mktemp, verify=False, and tar extraction without a filter before Python 3.14. os.path.join drops the base when a later part is absolute. python -O removes an assert that checks input. [major]",
"text: Before Python 3.15, open without encoding uses the locale. On Windows this is often not UTF-8. [minor]",
"time: Check for a naive datetime in stored, sent, or compared times. datetime.utcnow gives a naive value. [major]",
"truth: Check truth tests and or defaults where 0, an empty string, or an empty list is a valid value. [minor]",
// skip: all three lines unchanged
```

| Old line | Verdict | Reason |
|---|---|---|
| defaults, closures | merge | Both are shared state. |
| exceptions | reword | Adds what a bare except stops (checked: docs.python.org `asyncio-exceptions`, `exceptions`). |
| finally | **drop, out of date** | Python 3.14 gives a SyntaxWarning (checked: `compound_stmts`, PEP 765). |
| resources | reword | The "with" advice is obvious. |
| typing | reword as none | Type checkers cover the rest. |
| async-blocking, async-tasks | merge | The kept-reference rule is checked (`asyncio-task`). |
| iteration | reword | `zip` strict is checked (`functions`). |
| threads | reword | The free-threaded build is officially supported (checked: What's New 3.14). |
| imports | drop | Tests or the first run show a cycle; the rest is noise (judgment). |
| packaging | keep | |
| injection, sql | merge | One class, and `injection` stays protected. |
| deserialization | reword | Adds loaders that run pickle (checked: joblib, pandas and numpy docs). |
| unsafe-calls | reword | eval and exec move to `injection`. Tar, join and `-O` are checked. |
| truth | reword | `is` with a literal already warns (checked: What's New 3.8). |
| all three skips | keep | |

`processes`, `text` and `time` are new. Their facts are checked (`subprocess`, `multiprocessing`, What's New 3.15, `datetime`).

**C#**
```ts
"async-tasks: Check for async void outside event handlers, also an async lambda passed as an Action. No caller can await it, and its exception can end the process. Check for a task that nobody awaits or observes. [major]",
"blocking: Check for .Result, .Wait(), or GetAwaiter().GetResult() on a task. The call can deadlock with a synchronization context and starve the thread pool without one. [major]",
"cancellation: Check that each received CancellationToken goes to the async calls below it. A catch of Exception also catches the cancel. [minor]",
"resources: Check that each IDisposable that the code creates and owns gets a Dispose call on every path. A new HttpClient per request can use up the ports. [major]",
"nulls: Check for a possible null that the compiler cannot see: the ! operator, JSON or database values, and code without nullable annotations. [major]",
"linq: Check for an IEnumerable that code enumerates twice. Check for a deferred query that runs after its source or captured state changes. [major]",
"exceptions: Check for a catch that hides an error and goes on with a wrong result. [major]",
"races: GetOrAdd of ConcurrentDictionary can run its factory more than once. A DbContext allows one operation at a time. [major]",
"equality: Check for a mutable hash key. A record compares a list or array member by reference. [major]",
"strings: StartsWith, EndsWith, IndexOf, and Compare on strings use the current culture by default. Keys, paths, and protocol text need StringComparison.Ordinal. Stored numbers and dates need the invariant culture. [major]",
"time: Check for DateTime.Now in stored, sent, or compared times. Use DateTime.UtcNow or DateTimeOffset, and check DateTimeKind on parse. [major]",
"structs: A method call that changes a struct in a property, a readonly field, or a foreach variable changes a copy. [major]",
"queries: Check IQueryable and EF Core code for a query in a loop (N+1). Check for ToList or AsEnumerable before a filter, which loads the whole table. [major]",
"scopes: A singleton must not hold a scoped service, such as a DbContext. [major]",
"events: Check that each += on a long-lived publisher has a -= when the subscriber ends. Else the handler keeps the subscriber alive. [major]",
"unsafe-calls: Path.Combine drops the base when a later part is rooted. Check paths from outside input. [major]",
"unity: In Unity code, check for ?., ??, or is null on a UnityEngine.Object. They skip the destroyed-object check of ==. [major]",
// skip
"a missing ConfigureAwait(false) in application code, or in a library that does not use it",
"a missing sealed, readonly, or static modifier that changes no behavior",
```

| Old line | Verdict | Reason |
|---|---|---|
| async-void, tasks | merge | The exception goes to the active synchronization context, so it "can" end the process (checked: MSDN async best practices). The lambda case is checked (VSTHRD101). |
| blocking | reword | Thread-pool starvation is checked (ASP.NET Core best practices). |
| cancellation | reword | Adds the wrong catch (judgment). |
| configure-await | drop | Low value; the skip line stays. |
| dispose | reword, rename to resources | Now protected. The HttpClient case is checked (HttpClient guidelines). |
| nulls | reword | The compiler reports the plain case. |
| linq, time, events | keep | |
| exceptions | reword | `throw ex` is CA2200, a warning by default (checked). |
| races | reword | The generic text duplicates the module. New facts are checked (`GetOrAdd`, DbContext docs). |
| equality | reword | CS0659 is a compiler diagnostic (checked). Record members by reference is my judgment. |
| strings | reword | Names the culture-sensitive methods (checked: string best practices). |
| structs | **reword, partly wrong** | A direct write to a property or foreach copy is a compile error (checked: CS1612, CS1654). Method calls are silent. |
| queries | **reword, out of date** | Since EF Core 3, an untranslatable filter throws (checked: `client-eval`). |
| unity | keep | `?.` and `??` are checked (Unity `Object` docs). |
| skip: var or explicit type | drop | The common do-not-flag list covers style. |
| skips: ConfigureAwait, sealed | keep | |

`scopes` and `unsafe-calls` are new and checked (DI service lifetimes, `Path.Combine`).

**Common lines:** keep `LANGUAGE_INTRO` and `SKIP_COMMON`. `SKIP_COMMON` partly repeats the do-not-flag list, but saving about 50 characters does not justify changing every prompt.

## 4. Classes that no list covers today

| Class | C++ | C# | Rust | Python | TypeScript |
|---|---|---|---|---|---|
| An absolute path replaces the base | added | added | added | added | `path.resolve` |
| Work cancelled halfway | coroutine lifetime | catch of the cancel | added | `CancelledError` | late responses |
| Silent truncation or conversion | overloads | culture | `as`, `zip` | `zip`, encoding | large JSON integers |
| Process or build defaults | terminate | service scopes | release wrapping, features | start method, `-O` | unhandled rejection |

I also drafted a TypeScript list: 8 items, 1,186 characters, same rules. It is not part of this plan; see question 3.

## 5. Prompt size (characters)

| Language | List before | List after | Whole block before | Whole block after |
|---|---|---|---|---|
| Rust | 0 | 2,733 | 0 | 3,136 |
| C++ | 2,685 | 2,683 | 3,088 | 3,086 |
| C | 1,517 | 1,546 | 1,920 | 1,949 |
| Python | 2,425 | 2,464 | 2,828 | 2,867 |
| C# | 2,586 | 2,668 | 2,989 | 3,071 |

I held the sizes level because `languages.ts:10` records that a longer prompt cost recall.

## 6. How to ship

| Option | Assessment |
|---|---|
| (a) All hidden | Rust users get nothing until a measurement that may have no Rust cases. |
| **(b) Rust now, the rest as a variant** | Prompts without `.rs` files stay byte-identical. The rewrite gets a harm check. |
| (c) All default now | Changes C++ and Python prompts with no measurement. |

- The Opus 5.6 guide has no code review advice. It says to keep Opus 5.5 prompts and change them only for a behavior it describes (checked). That argues against (c).
- **Order matters.** `ab.ts:317` refuses a stored baseline with another prompt version. If the control starts on 2.10, landing 2.11 later blocks its reuse.

**WP-LC1: Rust default (`implementer`, before the control)**
- **Decision (main session, 2026-12-21):** prompt 2.11 also ships the section 3 text of the three wrong lines: C++ `atomics`, C++ `windows`, and C# `structs`. All other existing lines keep their bytes and wait for `lists2`.
- **Code:**
  - `languages.ts`: `CHECKLISTS.rust` last, plus `EXT`.
  - `review.ts:28`: version 2.11 and its history comment.
  - `model.ts:720`: `LANGUAGE_LABEL` gets "Rust".
- **Failing tests first:**
  - `languages.test.ts`: `.rs` and `.RS` map to `rust`; `rust` is last; `.rs` + `.cpp` + `.h` gives `["cpp", "rust"]`; `Cargo.toml` gives none.
  - `prompt.test.ts:938`: the four old languages keep the old hash, and Rust gets its own.
  - `prompt.test.ts:1031`: expects `2.11+architecture+handoff`.
  - `jobs.test.ts:1918`: a `.rs` file adds the list to both agents.
  - `m4.e2e.ts:57` and `review-v2.e2e.ts:95,101`: the new label.
- **Control mutation:** remove `.rs` from `EXT`; the tests must go red.
- **Docs:** BRIEF line 461, `spec.md` 42 and 90, `docs/guide/review-profiles.md:50`, CHANGELOG, ledger, screenshots.
- **Main risk:** landing after the control starts.

**WP-LC2: hidden variant `lists2` (`implementer`, after WP-LC1)**
- **Code:**
  - `languages.ts`: `CHECKLISTS_2`, and an optional `lists` argument on `languageLines` and `withLanguages`.
  - `catalog.ts`: `lists2(p)`, like `handoff(p)`.
  - `jobs.ts` 1743, 1761, 3032, 3048: pass the lists.
  - `dto.ts`: `VARIANTS`. `verdicts.json`: a not-measured entry.
  - No switch in `profiles.ts`. `improve.ts` stays unchanged.
- **Failing tests first:**
  - The default prompt keeps its bytes.
  - `lists2` changes both agents.
  - Rust is the same in both.
  - The form tests also cover `CHECKLISTS_2`.
  - The C# names `resources` and `async-tasks` are never hidden.
  - The `VARIANTS` list test.
- **Main risk:** renamed categories also change what the check may hide.

**WP-LC3: after the measurement (`implementer`).** Ship the lists as the default with a version bump, or remove them.

## 7. What the measurement should look at

- **C++:** false findings on atomics, moved-from objects and handles should fall. Watch recall on lifetime, lost wakeups, thread shutdown and overload changes.
- **Python:** None use, cancelled tasks, `zip` truncation, naive times, encoding. Check that dropping `finally` and `imports` loses nothing.
- **C#:** disposal and lost tasks (now protected), culture, struct copies, early `ToList`.
- **Rust:** FFI contracts, panics on input, integer wrap, cancellation, unsafe soundness.
- **Limits of the set:**
  - The committed case type allows only typescript, cpp and python (`cases.ts:51`). Local cases carry the language "unknown" (`local.ts:1376`).
  - Whether any case has `.rs` or `.cs` files is unverified. A script that prints only extension counts would answer it.
  - Without such cases, Rust needs a small hand-written probe: one defect and one clean twin per line.

## Questions for the user

1. **Can the control wait for WP-LC1?** I recommend yes. If it already runs, hold Rust until that wave ends.
2. **What ships `lists2`?** The verdict tool passes a variant only at +4 points or more, which this will not reach. I recommend fixing the rule now: ship unless it reports harm, too many false findings (fail-fp) or too much cost (fail-cost).
3. **Do you want a TypeScript list?** I recommend yes, as its own variant after `lists2`, so the two effects stay separate.

## Not checked, and disclosures

- **Judgment, not checked:** the value of each line for Opus 5.6, all severity levels, and the claims marked above. "Long is 32 bits" is an old claim that I did not confirm in the source text.
