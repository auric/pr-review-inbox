// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Built-in checklists for the languages of a change. Only review runs of a profile with languageChecks get them.
import { posix } from "node:path";
import type { AgentSpec } from "./claude";
import type { DiffFile } from "./diffmap";

// Item form: "<category>: <sentences> [<usual severity>]". tests/review/languages.test.ts checks the form and the sentence length.
// skip: the common false positives of the language. docs/eval/results.md: a longer prompt cost recall, so each list stays short.
export const CHECKLISTS = {
  cpp: {
    title: "C++",
    items: [
      "lifetime: Check that no reference, pointer, iterator, string_view, span, or captured reference outlives its object. [major]",
      "ownership: Check that each resource has one owner that frees it on every path, also on early return or throw. [major]",
      "exceptions: Check that a throw leaves each object valid and frees what it took. Destructors, moves, and swap must not throw. [major]",
      "ub: Check for undefined behavior: out-of-bounds access, null dereference, signed overflow, uninitialized reads, bad casts, and aliasing breaks. [major]",
      "integers: Check signed and unsigned mixes, narrowing, size_t to int, and overflow in size or index math. A real input must reach it. [major]",
      "iterators: Check that no code uses an iterator, pointer, or reference into a container after an insert, erase, or reallocation. [major]",
      "move: Check that no code reads a moved-from object. A std::move that copies or blocks copy elision is minor. [major]",
      "copy: Check that a class that owns a resource defines or deletes copy and move. A shallow copy of an owner is a finding. [major]",
      "inheritance: Check for object slicing, and for a base without a virtual destructor that code deletes through a base pointer. [major]",
      "races: Check that each shared mutable object has one lock or atomic rule, and that every access follows it. [major]",
      "atomics: Relaxed order is correct for a plain counter. An atomic that publishes other data needs a release store and an acquire load. [major]",
      "locks: Check the lock order across mutexes, callbacks under a lock, and condition waits without a predicate loop. [major]",
      "threads: Check that each thread joins on every path. No object may end while another thread still uses it. [major]",
      "abi: When a header or an exported type changes, Grep its users. A layout, signature, or default change that breaks them is a finding. [major]",
      "templates: Check templates with the types that callers pass: a wrong overload by ADL, a silent conversion, or a missing constraint. [minor]",
      "const: Report a missing const only when code can change shared state through it, or a const caller breaks. [minor]",
      "windows: Check each handle against its failure value, INVALID_HANDLE_VALUE or NULL. Use its own close function on every path. Read GetLastError at once after the failed call. [major]",
      "windows-types: On Windows, long is 32 bits. Check truncation of size_t and pointers to DWORD, LONG, or int. Free memory in the module that allocated it. [major]",
    ],
    skip: [
      "a raw pointer or reference that owns nothing, as a request for a smart pointer",
      "a pass by value of a cheap type, such as string_view, span, or an int",
      "a missing noexcept, override, or [[nodiscard]] that changes no behavior",
    ],
  },
  c: {
    title: "C",
    items: [
      "memory: Check that each allocation has one free on every path, also on error paths. Check for use after free and double free. [major]",
      "bounds: Check each index and copy length against the buffer size. Check for off-by-one errors and for a VLA with a size from outside input. [major]",
      "strings: Check strcpy, strcat, sprintf, and gets for overflow. Check that each string has its terminator. strncpy adds none when the source is too long. Use snprintf or another bounded function, and check the result for truncation. [major]",
      "integers: Check size math before malloc for overflow. Check signed and unsigned mixes, and integer promotion that changes a result. [major]",
      "pointers: Check for a missing null check after an allocation. Check for aliasing breaks and casts that drop const or volatile. [major]",
      "errors: Check that the code tests each return value that can show a failure. Read errno at once after the failed call. [major]",
      "races: Check that each shared mutable object has one lock or atomic rule, and that every access follows it. A signal handler may call only async-signal-safe functions. [major]",
      "format: Check for outside input that the code passes as the format string of printf or a similar function. [blocker]",
      "macros: Check that a macro puts parentheses around each argument and around its body. Check for an argument with side effects that the macro uses twice. [major]",
    ],
    skip: ["a goto to a cleanup label on an error path", "a cast of the malloc result, or a missing cast"],
  },
  python: {
    title: "Python",
    items: [
      "defaults: Check for a mutable default argument that a call changes. The state then leaks between calls. [major]",
      "exceptions: Check for a bare except or a broad except that hides an error and goes on with a wrong result. [major]",
      "finally: Check for a return, break, or continue in a finally block. It drops the active exception. [major]",
      "resources: Check that each file, socket, lock, and connection closes on every path. Expect a with block or try and finally. [minor]",
      "typing: Check that annotations match the runtime values, for example a missing None check for an Optional. Missing hints are not findings. [minor]",
      "async-blocking: Check for a blocking call in a coroutine: time.sleep, requests, or file, database, or subprocess work without await. [major]",
      "async-tasks: Check for a coroutine that nobody awaits, a task with no kept reference, and state that changes across an await. [major]",
      "closures: Check for a lambda or an inner function in a loop that reads the loop variable later. Each one sees the last value. [major]",
      "iteration: Check for a change to a list, dict, or set during iteration over it. Check for an iterator that code reads twice. [major]",
      "threads: Check shared state across threads. The GIL does not make a read-modify-write step atomic. [major]",
      "imports: Check that an import does no I/O, network call, or global state change, and that it adds no import cycle. [minor]",
      "packaging: Check that each new import has a declared dependency. Check version bounds and moved modules that can break users. [major]",
      "injection: Check subprocess calls with shell=True or one command string, and os.system, with outside input. Pass a list of arguments. [blocker]",
      "deserialization: Check pickle, marshal, shelve, and yaml.load without SafeLoader on data from outside the process. [blocker]",
      "sql: Check SQL text that f-strings, format, %, or + build from variables. Outside input in that text is a finding. Use query parameters. [blocker]",
      "unsafe-calls: Check eval and exec on outside input, file paths from user input without a check, tempfile.mktemp, and verify=False. [major]",
      "truth: Check for is used for value equality. Check truth tests where 0, an empty string, or an empty list is valid. [minor]",
    ],
    skip: [
      "an f-string or % format in a log call",
      "a broad except in a top-level handler that logs the error and stops or retries",
      "a missing type hint or docstring",
    ],
  },
  csharp: {
    title: "C#",
    items: [
      "async-void: Check for async void outside event handlers. No caller can await it, and its exception ends the process. [major]",
      "blocking: Check for .Result, .Wait(), or GetAwaiter().GetResult() on a task. With a synchronization context, the call can deadlock. [major]",
      "tasks: Check for a task that nobody awaits or observes. Its exception gets lost, and its work can outlive the caller. [major]",
      "cancellation: Check that each received CancellationToken goes to the async calls below it. A dropped token stops cancel and timeout. [minor]",
      "configure-await: Where library code uses ConfigureAwait(false), check that each new await in it does the same. [minor]",
      "dispose: Check that each IDisposable that the code creates and owns gets a using or a Dispose call on every path. [major]",
      "nulls: Check for a possible null at a dereference, also after the null-forgiving operator. The ! hides the warning, not the null. [major]",
      "linq: Check for an IEnumerable that code enumerates twice. Check for a deferred query that runs after its source or captured state changes. [major]",
      "exceptions: Check for a catch that hides an error and goes on with a wrong result. Check for throw ex, which drops the stack trace. [major]",
      "races: Check that each shared mutable field, also a static one, has one lock or atomic rule. Every access must follow it. [major]",
      "equality: Check that a type that overrides Equals also overrides GetHashCode on the same fields. Check for a mutable hash key. [major]",
      "strings: Check compare, sort, ToUpper, and ToLower for culture. Keys, identifiers, and protocol text need StringComparison.Ordinal or the invariant culture. [major]",
      "time: Check for DateTime.Now in stored, sent, or compared times. Use DateTime.UtcNow or DateTimeOffset, and check DateTimeKind on parse. [major]",
      "structs: A method call that changes a struct in a property, a readonly field, or a foreach variable changes a copy. [major]",
      "queries: Check IQueryable and EF Core code for a query in a loop (N+1). Check for client evaluation over a large table. [major]",
      "events: Check that each += on a long-lived publisher has a -= when the subscriber ends. Else the handler keeps the subscriber alive. [major]",
      "unity: In Unity code, check for ?., ??, or is null on a UnityEngine.Object. They skip the destroyed-object check of ==. [major]",
    ],
    skip: [
      "var or an explicit type, and an expression body or a block body",
      "a missing ConfigureAwait(false) in application code, or in a library that does not use it",
      "a missing sealed, readonly, or static modifier that changes no behavior",
    ],
  },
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
} as const;

export type Language = keyof typeof CHECKLISTS;
type Checklists = Record<Language, { title: string; items: readonly string[]; skip: readonly string[] }>;

// docs/plans/review-v2/language-checks.md section 3: the reviewed lists of the hidden variant "lists2". A new category name must keep
// its bug class in review.ts BUG_CLASSES, because the check never hides those classes.
export const CHECKLISTS_2: Checklists = {
  cpp: {
    ...CHECKLISTS.cpp,
    items: [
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
    ],
    skip: [
      "a raw pointer or reference that owns nothing, as a request for a smart pointer",
      "a temporary in the header of a range-based for in C++23 or later, which lives until the loop ends",
      "a missing const, noexcept, override, or [[nodiscard]] that changes no behavior",
    ],
  },
  c: {
    ...CHECKLISTS.c,
    items: [
      "memory: Check that each allocation has a null check and one free on every path. Check for use after free. On failure, p = realloc(p, n) leaks the old block. [major]",
      "bounds: Check each index and copy length against the buffer size, and size math before malloc for overflow. Check a VLA with a size from outside input. [major]",
      "strings: Check strcpy, strcat, and sprintf for overflow. strncpy adds no terminator when the source is too long. Check the result of snprintf for truncation. [major]",
      "conversions: Check signed and unsigned mixes, and integer promotion that changes a result. A negative char is a wrong index and an invalid argument of isalpha. Check for casts that break alignment or aliasing. [major]",
      "errors: Check each return value where an ignored failure gives a wrong result, also a short read or write. Read errno at once after the failed call. [major]",
      "races: A signal handler may call only async-signal-safe functions. It may share only volatile sig_atomic_t and lock-free atomic objects. [major]",
      "format: Check for outside input that the code passes as the format string of printf or a similar function. [blocker]",
      "macros: Check for a macro that evaluates an argument with side effects twice, or that lacks parentheses that a caller needs. [major]",
      "padding: Check a whole struct that goes to a file or the network. Its padding can hold old memory, and its layout differs between builds. [major]",
    ],
  },
  python: {
    ...CHECKLISTS.python,
    items: [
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
    ],
  },
  csharp: {
    ...CHECKLISTS.csharp,
    items: [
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
    ],
    skip: [
      "a missing ConfigureAwait(false) in application code, or in a library that does not use it",
      "a missing sealed, readonly, or static modifier that changes no behavior",
    ],
  },
  rust: CHECKLISTS.rust,
};
export const LANGUAGES = Object.keys(CHECKLISTS) as Language[];

// GCC "Options Controlling the Kind of Output" names .c, .h, and the C++ suffixes. .ipp, .inl, .tpp: included template code.
// .ixx: MSVC module units. .cppm: Clang module units. A .h file gets the C++ list. A change with .c files also gets the C list.
// .csx: C# scripts. Razor and cshtml markup files get no list.
const EXT: Record<string, Language> = {
  ".c": "c",
  ...Object.fromEntries(
    [".cpp", ".cc", ".cp", ".cxx", ".c++", ".h", ".hh", ".hp", ".hpp", ".hxx", ".h++", ".tcc", ".ipp", ".inl", ".tpp", ".ixx", ".cppm"].map(
      (e) => [e, "cpp"],
    ),
  ),
  ".py": "python",
  ".pyi": "python",
  ".pyw": "python",
  ".cs": "csharp",
  ".csx": "csharp",
  ".rs": "rust",
};

// The languages of the text files in the diff, in LANGUAGES order. A deleted file counts by its old path.
export function languagesOf(files: DiffFile[]): Language[] {
  const found = new Set<Language | undefined>(
    files.filter((f) => !f.binary).map((f) => EXT[posix.extname(f.path ?? f.oldPath ?? "").toLowerCase()]),
  );
  return LANGUAGES.filter((l) => found.has(l));
}

export const LANGUAGE_INTRO = [
  "The change has files in the languages below. Check the changed code against each list.",
  "Use a point only where the code uses that feature. Use the word before the colon as the category.",
  "The level in brackets is the usual level. Lower it for a rare trigger or a small impact.",
];

export const SKIP_COMMON =
  "In each language, do not report linter or analyzer warnings, formatting, generated files, or speed-ups without a shown hot path.";

export function languageLines(langs: Language[], lists: Checklists = CHECKLISTS): string[] {
  if (!langs.length) return [];
  return [
    ...LANGUAGE_INTRO,
    ...langs.flatMap((l) => [
      `${lists[l].title} list:`,
      ...lists[l].items.map((i) => `- ${i}`),
      `Do not report in ${lists[l].title}:`,
      ...lists[l].skip.map((i) => `- ${i}`),
    ]),
    SKIP_COMMON,
  ];
}

// Adds the checklists to the prompt of an agent.
export const withLanguages = (a: AgentSpec, langs: Language[], lists?: Checklists): AgentSpec =>
  langs.length ? { ...a, prompt: [a.prompt, ...languageLines(langs, lists)].join("\n") } : a;
