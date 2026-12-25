// Adapted from OmniRoute (MIT) open-sse/utils/errorPathRedaction.ts
// (commits 6bfc15beae, bfdfdba58a) — see NOTICE. Linear-time stack-frame
// recognition and absolute-path redaction for long provider error texts.
const SOURCE_EXT = [
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts",
    "py", "pyw", "rb", "go", "rs", "java", "kt", "kts", "scala", "cs",
    "php", "swift", "lua", "pl", "dart", "ex", "exs", "erl", "jl", "sh",
    "bash", "ps1", "sql",
];
const NATIVE_EXT = ["node", "so", "dylib", "dll"];
const COMMON_FILE_EXT = [
    "txt", "json", "env", "log", "yml", "yaml", "xml", "csv", "md", "conf", "ini",
];
const LEADING_PATH_PUNCTUATION = "'\"`([{<";
const TRAILING_PATH_PUNCTUATION = "'\"`)]}>.,;:!?";
const PATH_SPAN_END_PUNCTUATION = "'\"`)]}>.,;:!?";
const FILE_URI_PREFIX = "file://";
const HTTP_METHODS = [
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "HEAD",
    "CONNECT",
    "TRACE",
];
const CLEAR_PROSE_BOUNDARIES = [
    "after",
    "because",
    "before",
    "but",
    "crashed",
    "denied",
    "eacces",
    "enoent",
    "expired",
    "failed",
    "rejected",
    "retry",
    "then",
    "when",
    "while",
];
const POSIX_FILESYSTEM_ROOTS = [
    "/Users",
    "/app",
    "/boot",
    "/data",
    "/dev",
    "/etc",
    "/home",
    "/media",
    "/mnt",
    "/nix",
    "/opt",
    "/private",
    "/proc",
    "/root",
    "/run",
    "/srv",
    "/sys",
    "/tmp",
    "/usr",
    "/var",
    "/workspace",
];
const WINDOWS_ROOT_RELATIVE_ROOTS = new Set([
    "program files",
    "programdata",
    "temp",
    "users",
    "windows",
]);
function isWindowsAbsolutePathAt(value, start) {
    const remaining = value.length - start;
    if (remaining > 2) {
        const first = value.charCodeAt(start);
        const second = value.charCodeAt(start + 1);
        if ((first === 0x5c && second === 0x5c) || (first === 0x2f && second === 0x2f)) {
            return true;
        }
    }
    if (remaining < 3 || value.charCodeAt(start + 1) !== 0x3a)
        return false;
    const driveLetter = value.charCodeAt(start);
    const isAsciiLetter = (driveLetter >= 0x41 && driveLetter <= 0x5a) || (driveLetter >= 0x61 && driveLetter <= 0x7a);
    return (isAsciiLetter && (value.charCodeAt(start + 2) === 0x2f || value.charCodeAt(start + 2) === 0x5c));
}
function isWindowsAbsolutePath(value) {
    return isWindowsAbsolutePathAt(value, 0);
}
function isWindowsRootRelativePathAt(value, start) {
    if (value.charCodeAt(start) !== 0x5c ||
        value.charCodeAt(start + 1) === 0x5c ||
        isWhitespace(value[start + 1])) {
        return false;
    }
    // Reads only the first folder: this runs at every separator of a token.
    let folderEnd = start + 1;
    while (folderEnd < value.length &&
        value.charCodeAt(folderEnd) !== 0x5c &&
        !isWhitespace(value[folderEnd])) {
        folderEnd++;
    }
    const root = value.slice(start + 1, folderEnd).toLowerCase();
    if (WINDOWS_ROOT_RELATIVE_ROOTS.has(root))
        return true;
    const tokenEnd = value.charCodeAt(folderEnd) === 0x5c ? folderEnd + 1 : folderEnd;
    // The token goes on after the folder and its separator.
    if (tokenEnd < value.length && !isWhitespace(value[tokenEnd]))
        return true;
    return tokenContainsPathExtensionEvidence(value, start + 1, tokenEnd);
}
function hasAbsoluteFileUriAt(value, start) {
    const prefixEnd = start + FILE_URI_PREFIX.length;
    return (value.length > prefixEnd &&
        value.slice(start, prefixEnd).toLowerCase() === FILE_URI_PREFIX &&
        !isWhitespace(value[prefixEnd]));
}
function hasAbsoluteFileUri(value) {
    return hasAbsoluteFileUriAt(value, 0);
}
function isSyntacticallyAbsolutePathAt(value, start) {
    return (value.charCodeAt(start) === 0x2f ||
        isWindowsAbsolutePathAt(value, start) ||
        isWindowsRootRelativePathAt(value, start) ||
        hasAbsoluteFileUriAt(value, start));
}
function isAsciiDigit(code) {
    return code >= 0x30 && code <= 0x39;
}
function isAsciiLetter(code) {
    return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}
function isAsciiAlphaNumeric(code) {
    return isAsciiDigit(code) || isAsciiLetter(code);
}
// Path absolut boleh didahului tanda baca (mis. `@/home/u`, `path#/home/u`,
// `open 'x'=/home/u`, `_/home/u`) atau flag compiler pendek (`-I/home/u`).
// Karakter alfanumerik biasa sebelum `/` tetap penanda path relatif
// (`a/b/c`) dan tidak dijadikan boundary.
function isShortFlagPrefixBefore(value, index) {
    let start = index;
    while (start > 0 && index - start < 3 && isAsciiLetter(value.charCodeAt(start - 1)))
        start--;
    if (start === index || value.charCodeAt(start - 1) !== 0x2d)
        return false;
    if (start === 1)
        return true;
    const before = value[start - 2];
    return isWhitespace(before) || LEADING_PATH_PUNCTUATION.includes(before);
}
function isPathSpanBoundaryAt(value, index) {
    if (index === 0)
        return true;
    const previous = value[index - 1];
    if (isWhitespace(previous))
        return true;
    const previousCode = value.charCodeAt(index - 1);
    if (previousCode !== 0x2f && previousCode !== 0x5c && !isAsciiAlphaNumeric(previousCode))
        return true;
    return isShortFlagPrefixBefore(value, index);
}
function hasHttpUrlSchemeBefore(value, slashIndex) {
    for (const scheme of ["http:", "https:"]) {
        const schemeStart = slashIndex - scheme.length;
        if (schemeStart < 0 || value.slice(schemeStart, slashIndex).toLowerCase() !== scheme)
            continue;
        if (schemeStart === 0 || !isAsciiAlphaNumeric(value.charCodeAt(schemeStart - 1)))
            return true;
    }
    return false;
}
function isWhitespace(value) {
    return /\s/.test(value);
}
function isRouteContextWord(value) {
    return value === "Route" || HTTP_METHODS.includes(value);
}
function hasRouteContextBefore(value, candidateIndex) {
    let index = candidateIndex - 1;
    while (index >= 0 &&
        (isWhitespace(value[index]) ||
            value.charCodeAt(index) === 0x28 ||
            value.charCodeAt(index) === 0x3a)) {
        index--;
    }
    const contextEnd = index + 1;
    while (index >= 0 && isAsciiAlphaNumeric(value.charCodeAt(index)))
        index--;
    return isRouteContextWord(value.slice(index + 1, contextEnd));
}
function isRouteContextToken(value) {
    let end = value.length;
    while (end > 0 && !isAsciiAlphaNumeric(value.charCodeAt(end - 1)))
        end--;
    let start = end;
    while (start > 0 && isAsciiAlphaNumeric(value.charCodeAt(start - 1)))
        start--;
    return isRouteContextWord(value.slice(start, end));
}
// Route shielding hanya untuk path relatif API (mis. /v1/models). Path
// absolut yang dikenal (root filesystem) atau berekstensi file tetap wajib
// diredaksi meskipun didahului GET/POST/Route.
function isRouteShieldedPosixPathAt(value, start) {
    if (value.charCodeAt(start) !== 0x2f || isWindowsAbsolutePathAt(value, start))
        return false;
    if (isKnownPosixFilesystemPathAt(value, start))
        return false;
    const tokenEnd = trimPathSpanEnd(value, start, findTokenEnd(value, start));
    if (tokenEnd <= start)
        return true;
    return !looksLikeAbsolutePath(value.slice(start, tokenEnd));
}
function matchesPosixFilesystemRootAt(value, start, root) {
    if (!value.startsWith(root, start))
        return false;
    const rootEnd = start + root.length;
    return (rootEnd === value.length ||
        value.charCodeAt(rootEnd) === 0x2f ||
        PATH_SPAN_END_PUNCTUATION.includes(value[rootEnd]));
}
function isKnownPosixFilesystemPathAt(value, start) {
    return POSIX_FILESYSTEM_ROOTS.some((root) => matchesPosixFilesystemRootAt(value, start, root));
}
function isKnownPosixFilesystemPath(value) {
    return isKnownPosixFilesystemPathAt(value, 0);
}
function looksLikeAbsolutePath(token) {
    // POSIX: common filesystem roots, with or without a source extension.
    // Windows: drive-letter, UNC, or extended-length absolute paths.
    // Source-file paths rooted elsewhere remain covered by SOURCE_EXT below.
    if (token.length < 4 || token.length > 2048)
        return false;
    const isPosix = token.charCodeAt(0) === 0x2f;
    const isWindows = isWindowsAbsolutePath(token) || isWindowsRootRelativePathAt(token, 0);
    if (!isPosix && !isWindows)
        return false;
    if (isWindows)
        return true;
    if (isKnownPosixFilesystemPath(token))
        return true;
    // Query/fragment bukan bagian nama file: `app.js?x=1` tetap berekstensi js.
    const queryIndex = token.search(/[?#]/);
    const tokenPathEnd = queryIndex >= 0 ? queryIndex : token.length;
    const dot = token.lastIndexOf(".", tokenPathEnd - 1);
    if (dot <= 0 || dot === tokenPathEnd - 1)
        return false;
    const extension = token
        .slice(dot + 1, tokenPathEnd)
        .split(":", 1)[0]
        .toLowerCase();
    return (SOURCE_EXT.includes(extension) ||
        NATIVE_EXT.includes(extension) ||
        COMMON_FILE_EXT.includes(extension));
}
function redactAbsolutePathToken(token, followsRouteContext) {
    let start = 0;
    let end = token.length;
    while (start < end && LEADING_PATH_PUNCTUATION.includes(token[start]))
        start++;
    while (end > start && TRAILING_PATH_PUNCTUATION.includes(token[end - 1]))
        end--;
    const candidate = token.slice(start, end);
    const isFileUri = hasAbsoluteFileUri(candidate);
    const pathCandidate = isFileUri ? candidate.slice(FILE_URI_PREFIX.length) : candidate;
    if (!isFileUri &&
        !isWindowsAbsolutePath(pathCandidate) &&
        !isWindowsRootRelativePathAt(pathCandidate, 0) &&
        pathCandidate.charCodeAt(0) === 0x2f &&
        followsRouteContext &&
        isRouteShieldedPosixPathAt(pathCandidate, 0)) {
        return token;
    }
    if (!isFileUri && !looksLikeAbsolutePath(pathCandidate))
        return token;
    return `${token.slice(0, start)}<path>${token.slice(end)}`;
}
function findPathQuote(value, start, quote, takeFirst) {
    let candidate = value.indexOf(quote, start);
    if (takeFirst || candidate < 0)
        return candidate < 0 ? value.length : candidate;
    while (candidate < value.length) {
        const nextQuote = value.indexOf(quote, candidate + 1);
        if (nextQuote < 0)
            return candidate;
        // Two separately quoted absolute paths are unambiguous. Close the first
        // candidate so the second one is scanned on its own; otherwise keep
        // consuming quotes fail-closed because POSIX filenames may contain them.
        if (isSyntacticallyAbsolutePathAt(value, nextQuote + 1))
            return candidate;
        candidate = nextQuote;
    }
    return value.length;
}
function findQuotedAbsolutePathStart(value, start, quote) {
    if (isSyntacticallyAbsolutePathAt(value, start))
        return start;
    // Tanda baca di awal kutipan (`'@/home/u/secret'`, `'#/srv/x'`) bukan
    // bagian dari path; cari awal path absolut setelahnya tanpa melintasi
    // karakter alfanumerik/whitespace/kutip.
    for (let index = start; index < value.length && index - start < 16; index++) {
        const ch = value[index];
        if (ch === quote || isWhitespace(ch))
            return -1;
        if (isAsciiAlphaNumeric(value.charCodeAt(index)))
            return -1;
        if (isSyntacticallyAbsolutePathAt(value, index + 1))
            return index + 1;
    }
    return -1;
}
function redactQuotedAbsolutePaths(value) {
    const parts = [];
    let copyStart = 0;
    let index = 0;
    while (index < value.length) {
        const quote = value[index];
        if (quote !== "'" && quote !== '"' && quote !== "`") {
            index++;
            continue;
        }
        const candidateStart = index + 1;
        const pathStart = findQuotedAbsolutePathStart(value, candidateStart, quote);
        if (pathStart < 0) {
            index++;
            continue;
        }
        const isShieldedRoute = hasRouteContextBefore(value, index) &&
            isRouteShieldedPosixPathAt(value, pathStart);
        // Route/API contexts use their first closing quote so a later quoted
        // filesystem path is still scanned independently. Filesystem candidates
        // take the last matching quote on the line: POSIX filenames may themselves
        // contain quote characters, whitespace, and punctuation, so earlier
        // matches are ambiguous and must fail closed rather than expose a suffix.
        const closingQuote = findPathQuote(value, candidateStart, quote, isShieldedRoute);
        if (isShieldedRoute) {
            if (closingQuote >= value.length)
                break;
            index = closingQuote + 1;
            continue;
        }
        parts.push(value.slice(copyStart, pathStart), "<path>");
        copyStart = closingQuote;
        if (closingQuote >= value.length)
            break;
        index = closingQuote + 1;
    }
    if (parts.length === 0)
        return value;
    parts.push(value.slice(copyStart));
    return parts.join("");
}
function findPathExtensionEnd(value, dot) {
    let end = dot + 1;
    const maxExtensionEnd = Math.min(value.length, end + 16);
    while (end < maxExtensionEnd && isAsciiAlphaNumeric(value.charCodeAt(end)))
        end++;
    if (end === dot + 1 || (end === maxExtensionEnd && isAsciiAlphaNumeric(value.charCodeAt(end)))) {
        return -1;
    }
    let hasLetter = false;
    for (let index = dot + 1; index < end; index++) {
        if (isAsciiLetter(value.charCodeAt(index)))
            hasLetter = true;
    }
    if (!hasLetter)
        return -1;
    while (value.charCodeAt(end) === 0x3a) {
        let coordinateEnd = end + 1;
        if (!isAsciiDigit(value.charCodeAt(coordinateEnd)))
            break;
        while (coordinateEnd < value.length && isAsciiDigit(value.charCodeAt(coordinateEnd))) {
            coordinateEnd++;
        }
        end = coordinateEnd;
    }
    if (end === value.length ||
        isWhitespace(value[end]) ||
        PATH_SPAN_END_PUNCTUATION.includes(value[end])) {
        return end;
    }
    return -1;
}
function findTokenEnd(value, start) {
    let end = start;
    while (end < value.length && !isWhitespace(value[end]))
        end++;
    return end;
}
function findExtensionEndInToken(value, start, end) {
    let lastExtensionEnd = -1;
    for (let index = start; index < end; index++) {
        const code = value.charCodeAt(index);
        if (code === 0x2f || code === 0x5c) {
            lastExtensionEnd = -1;
            continue;
        }
        if (code !== 0x2e)
            continue;
        const extensionEnd = findPathExtensionEnd(value, index);
        if (extensionEnd >= 0 && extensionEnd <= end)
            lastExtensionEnd = extensionEnd;
    }
    return lastExtensionEnd;
}
function tokenContainsPathExtensionEvidence(value, start, end) {
    for (let dot = start; dot < end; dot++) {
        if (value.charCodeAt(dot) !== 0x2e)
            continue;
        let extensionEnd = dot + 1;
        const maxExtensionEnd = Math.min(end, extensionEnd + 16);
        let hasLetter = false;
        while (extensionEnd < maxExtensionEnd && isAsciiAlphaNumeric(value.charCodeAt(extensionEnd))) {
            if (isAsciiLetter(value.charCodeAt(extensionEnd)))
                hasLetter = true;
            extensionEnd++;
        }
        if (extensionEnd === dot + 1 ||
            !hasLetter ||
            (extensionEnd === maxExtensionEnd &&
                extensionEnd < end &&
                isAsciiAlphaNumeric(value.charCodeAt(extensionEnd)))) {
            continue;
        }
        if (extensionEnd === end ||
            value.charCodeAt(extensionEnd) === 0x2f ||
            value.charCodeAt(extensionEnd) === 0x5c ||
            PATH_SPAN_END_PUNCTUATION.includes(value[extensionEnd])) {
            return true;
        }
    }
    return false;
}
function tokenContainsPathSeparator(value, start, end) {
    for (let index = start; index < end; index++) {
        const code = value.charCodeAt(index);
        if (code === 0x2f || code === 0x5c)
            return true;
    }
    return false;
}
/** Start of the next token with a filesystem separator, or the text length without one. */
function findFilesystemSeparatorToken(value, start) {
    let tokenStart = start;
    let previousToken = "";
    while (tokenStart < value.length) {
        while (tokenStart < value.length && isWhitespace(value[tokenStart]))
            tokenStart++;
        if (tokenStart >= value.length)
            return value.length;
        const tokenEnd = findTokenEnd(value, tokenStart);
        const token = value.slice(tokenStart, tokenEnd).toLowerCase();
        const isHttpUrl = token.includes("http://") || token.includes("https://");
        let separatorIndex = tokenStart;
        while (separatorIndex < tokenEnd &&
            value.charCodeAt(separatorIndex) !== 0x2f &&
            value.charCodeAt(separatorIndex) !== 0x5c) {
            separatorIndex++;
        }
        const precedingSeparatorCode = separatorIndex > tokenStart ? value.charCodeAt(separatorIndex - 1) : -1;
        const contextIndex = precedingSeparatorCode === 0x27 ||
            precedingSeparatorCode === 0x22 ||
            precedingSeparatorCode === 0x60
            ? separatorIndex - 1
            : separatorIndex;
        const isAbsolutePosixStart = separatorIndex === tokenStart ||
            precedingSeparatorCode === 0x27 ||
            precedingSeparatorCode === 0x22 ||
            precedingSeparatorCode === 0x60;
        const isShieldedRoute = separatorIndex < tokenEnd &&
            value.charCodeAt(separatorIndex) === 0x2f &&
            !isWindowsAbsolutePathAt(value, separatorIndex) &&
            (isRouteContextToken(previousToken) || hasRouteContextBefore(value, contextIndex)) &&
            (!isAbsolutePosixStart || isRouteShieldedPosixPathAt(value, separatorIndex));
        if (!isHttpUrl && separatorIndex < tokenEnd && !isShieldedRoute)
            return tokenStart;
        previousToken = value.slice(tokenStart, tokenEnd);
        tokenStart = tokenEnd;
    }
    return value.length;
}
/**
 * Keeps the token it found, and searches again only when that token is behind. Each search starts
 * after a CLEAR_PROSE_BOUNDARIES word. None of those words is a route word, so the kept token is
 * the one a new search would find.
 */
function createFilesystemSeparatorSearch(value) {
    let found = -1;
    return (start) => {
        if (found < start)
            found = findFilesystemSeparatorToken(value, start);
        return found < value.length;
    };
}
function trimPathSpanEnd(value, start, end) {
    while (end > start && PATH_SPAN_END_PUNCTUATION.includes(value[end - 1])) {
        // Jangan memotong `]` milik marker `[redacted]` yang sudah ditulis pass
        // kredensial; kalau dipotong, sisa `]` bocor setelah `<path>`.
        if (value[end - 1] === "]" &&
            end - start >= REDACTION_MARKER.length &&
            value.slice(end - REDACTION_MARKER.length, end).toUpperCase() === REDACTION_MARKER) {
            break;
        }
        end--;
    }
    return end;
}
function isClearProseBoundaryToken(value, start, end) {
    while (start < end && LEADING_PATH_PUNCTUATION.includes(value[start]))
        start++;
    end = trimPathSpanEnd(value, start, end);
    return CLEAR_PROSE_BOUNDARIES.includes(value.slice(start, end).toLowerCase());
}
function findUnquotedPathEnd(value, start, hasFilesystemSeparatorAfter, acceptFirstTokenPunctuation, acceptEndpointBeforeAnotherAbsolute, failClosedAmbiguity) {
    let tokenStart = start;
    let isFirstToken = true;
    let firstTokenEnd = -1;
    let firstTrimmedTokenEnd = -1;
    let lastPathTokenEnd = -1;
    let resolvedExtensionEnd = -1;
    let hasFilesystemEvidence = false;
    let hasUnresolvedFragments = false;
    const endOfLine = (from) => {
        let end = from;
        while (end < value.length && !isPhysicalLineSeparator(value.charCodeAt(end)))
            end++;
        return end;
    };
    const resolveEndpoint = (ignoreAmbiguity = false) => {
        // A deterministic filename extension pins the endpoint exactly, so there is
        // no ambiguity left to fail closed about -- the suffix cannot leak because we
        // know where it ends. Checked BEFORE the ambiguity branch, which otherwise
        // discarded a resolved endpoint the moment any prose followed it and swallowed
        // the rest of the line (#13144: `... provider.ts:42:7 with api_key=...` lost
        // its redacted-secret tail).
        if (resolvedExtensionEnd >= 0)
            return resolvedExtensionEnd;
        if (hasUnresolvedFragments && !ignoreAmbiguity) {
            // Only an *unequivocal* prefix — Windows, a file URI, or a known POSIX
            // filesystem root — may swallow the rest of the line to avoid exposing a
            // suffix like `Files\secret`. Separator evidence alone is not that:
            // every API route carries slashes, so treating it as unequivocal made an
            // ordinary `/v1/x/y` in prose truncate the message after it, which is
            // exactly what this function documents it must not do (#13144). Such a
            // span returns -1 and falls back to token-level handling instead.
            // Never cross a physical line break: following diagnostic lines belong
            // to the caller even for an unequivocal filesystem prefix.
            return failClosedAmbiguity ? endOfLine(start) : -1;
        }
        if (hasFilesystemEvidence && lastPathTokenEnd >= 0)
            return lastPathTokenEnd;
        if (acceptFirstTokenPunctuation &&
            firstTrimmedTokenEnd >= 0 &&
            firstTrimmedTokenEnd < firstTokenEnd) {
            return firstTrimmedTokenEnd;
        }
        return -1;
    };
    while (tokenStart < value.length) {
        const tokenEnd = findTokenEnd(value, tokenStart);
        const extensionEnd = findExtensionEndInToken(value, tokenStart, tokenEnd);
        const trimmedTokenEnd = trimPathSpanEnd(value, tokenStart, tokenEnd);
        if (isFirstToken) {
            firstTokenEnd = tokenEnd;
            firstTrimmedTokenEnd = trimmedTokenEnd;
            lastPathTokenEnd = trimmedTokenEnd;
            // A prose-looking token may itself be a directory name. It is a safe
            // boundary only when no later token carries path-separator evidence;
            // otherwise keep scanning so a filesystem suffix cannot survive.
        }
        else if (isClearProseBoundaryToken(value, tokenStart, tokenEnd) &&
            (!hasFilesystemSeparatorAfter(tokenEnd) || (!failClosedAmbiguity && !hasFilesystemEvidence))) {
            return resolveEndpoint();
        }
        const containsSeparator = tokenContainsPathSeparator(value, tokenStart, tokenEnd);
        const containsExtensionEvidence = tokenContainsPathExtensionEvidence(value, tokenStart, tokenEnd);
        if (containsSeparator) {
            lastPathTokenEnd = trimmedTokenEnd;
            hasFilesystemEvidence = true;
            hasUnresolvedFragments = false;
            resolvedExtensionEnd = extensionEnd >= 0 ? extensionEnd : -1;
            if (extensionEnd < 0 && containsExtensionEvidence) {
                resolvedExtensionEnd = trimmedTokenEnd;
            }
        }
        else if (extensionEnd >= 0) {
            resolvedExtensionEnd = extensionEnd;
            hasFilesystemEvidence = true;
            hasUnresolvedFragments = false;
        }
        else if (containsExtensionEvidence) {
            resolvedExtensionEnd = trimmedTokenEnd;
            hasFilesystemEvidence = true;
            hasUnresolvedFragments = false;
        }
        else if (!isFirstToken) {
            hasUnresolvedFragments = true;
        }
        let nextTokenStart = tokenEnd;
        while (nextTokenStart < value.length &&
            isWhitespace(value[nextTokenStart]) &&
            !isPhysicalLineSeparator(value.charCodeAt(nextTokenStart)))
            nextTokenStart++;
        if (nextTokenStart >= value.length ||
            isPhysicalLineSeparator(value.charCodeAt(nextTokenStart)))
            return resolveEndpoint();
        // A redaction marker ends the span: whatever follows was already made safe
        // by the credential pass, and swallowing it would erase that evidence.
        if (startsRedactedToken(value, nextTokenStart))
            return resolveEndpoint(true);
        if (isSyntacticallyAbsolutePathAt(value, nextTokenStart)) {
            // A route-shielded upcoming span (e.g. "POST /v1/foo") is never
            // filesystem-sensitive by design — see hasRouteContextBefore. Its mere
            // presence must not force ambiguous prose in between (like "Use POST")
            // to fail closed and swallow past it into the shielded route and
            // beyond; resolve with whatever evidence was already gathered instead.
            const endpoint = resolveEndpoint(hasRouteContextBefore(value, nextTokenStart));
            if (endpoint >= 0)
                return endpoint;
            return acceptEndpointBeforeAnotherAbsolute ? lastPathTokenEnd : -1;
        }
        tokenStart = nextTokenStart;
        isFirstToken = false;
    }
    return resolveEndpoint();
}
function isUnquotedPosixSpanCandidateAt(value, start) {
    const tokenEnd = findTokenEnd(value, start);
    const token = value.slice(start, tokenEnd);
    if (isKnownPosixFilesystemPath(token))
        return true;
    if (findExtensionEndInToken(value, start, tokenEnd) >= 0 ||
        tokenContainsPathExtensionEvidence(value, start, tokenEnd)) {
        return true;
    }
    let slashCount = 0;
    for (let index = start; index < tokenEnd; index++) {
        if (value.charCodeAt(index) === 0x2f)
            slashCount++;
    }
    // Any boundary-delimited absolute POSIX token is filesystem-sensitive by
    // default. Explicit Route/HTTP context is shielded by the caller before this
    // candidate check, so `/vault` is redacted while `Route /vault` is retained.
    return slashCount >= 1 && token.length > 1;
}
function redactUnquotedAbsolutePathSpans(value) {
    const hasFilesystemSeparatorAfter = createFilesystemSeparatorSearch(value);
    const parts = [];
    let copyStart = 0;
    let index = 0;
    while (index < value.length) {
        const previous = index > 0 ? value[index - 1] : "";
        const followsQuote = previous === "'" || previous === '"' || previous === "`";
        const hasCommonBoundary = isPathSpanBoundaryAt(value, index);
        // First, because the checks below read the rest of the token.
        if (!hasCommonBoundary) {
            index++;
            continue;
        }
        const startsForwardSlashUnc = value.charCodeAt(index) === 0x2f && value.charCodeAt(index + 1) === 0x2f;
        const startsHttpUrl = startsForwardSlashUnc && previous === ":" && hasHttpUrlSchemeBefore(value, index);
        const isWindowsPath = !followsQuote &&
            (isWindowsAbsolutePathAt(value, index) || isWindowsRootRelativePathAt(value, index)) &&
            !startsHttpUrl;
        const isFileUriPath = !followsQuote && hasAbsoluteFileUriAt(value, index);
        const isPosixStart = value.charCodeAt(index) === 0x2f;
        // Only a POSIX-style slash can be a shielded route. Skipping the
        // backward context scan for every other boundary keeps long runs of
        // punctuation/whitespace linear-time (no O(n^2) rescan to index 0).
        const isShieldedRoute = isPosixStart && !startsForwardSlashUnc &&
            hasRouteContextBefore(value, index) &&
            isRouteShieldedPosixPathAt(value, index);
        const isPosixPath = !followsQuote &&
            isPosixStart &&
            value.charCodeAt(index + 1) !== 0x2f &&
            !isShieldedRoute &&
            isUnquotedPosixSpanCandidateAt(value, index);
        if (!isWindowsPath && !isFileUriPath && !isPosixPath) {
            index++;
            continue;
        }
        // Whitespace makes an unquoted path ambiguous. Extend through adjacent
        // separator-bearing tokens or to a deterministic filename extension.
        // Unequivocal Windows, file-URI, and known-root candidates fail closed;
        // arbitrary extensionless POSIX text falls back to token-level handling so
        // ordinary `/x/y` route text is not redacted indiscriminately.
        const isKnownPosixPath = isKnownPosixFilesystemPathAt(value, index);
        const pathEnd = findUnquotedPathEnd(value, index, hasFilesystemSeparatorAfter, isWindowsPath || isFileUriPath || isKnownPosixPath, isWindowsPath || isFileUriPath || isKnownPosixPath, isWindowsPath || isFileUriPath || isKnownPosixPath);
        if (pathEnd < 0) {
            // #14110: an unknown-root POSIX candidate (e.g. `/custom/internal`,
            // not in POSIX_FILESYSTEM_ROOTS) is just as filesystem-sensitive as a
            // known-root one once it has multi-segment/extension evidence
            // (isPosixPath, computed above from isUnquotedPosixSpanCandidateAt) --
            // an unresolved ambiguous tail must not leave it exposed in clear text.
            // This intentionally also fail-closes an unknown-root API route in
            // prose with no anchor to resolve against (e.g. a bare `/v1/x/y.`
            // followed only by more prose): the shape is identical to a real
            // filesystem path and there is no reliable lexical discriminator
            // between the two (owner decision, #14110). A route immediately
            // followed by another absolute-path span (e.g. "... Use POST
            // /v1/y instead.") is unaffected -- that shape resolves to a definite
            // endpoint via acceptEndpointBeforeAnotherAbsolute and never reaches
            // this branch.
            const mustFailClosed = isWindowsPath || isFileUriPath || isKnownPosixPath || isPosixPath;
            if (mustFailClosed) {
                // An unequivocal filesystem prefix with an unknowable endpoint must
                // fail closed over the rest of the first line rather than expose a
                // suffix such as `Files\\secret` or `My Project`.
                parts.push(value.slice(copyStart, index), "<path>");
                copyStart = value.length;
                index = value.length;
                break;
            }
            index++;
            continue;
        }
        parts.push(value.slice(copyStart, index), "<path>");
        copyStart = pathEnd;
        index = pathEnd;
    }
    if (parts.length === 0)
        return value;
    parts.push(value.slice(copyStart));
    return parts.join("");
}
function isPhysicalLineSeparator(code) {
    return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}
function serializedLineSeparatorLengthAt(value, start) {
    if (value.charCodeAt(start) !== 0x5c)
        return 0;
    const marker = value[start + 1]?.toLowerCase();
    if (marker === "n" || marker === "r")
        return 2;
    const unicodeMarker = value.slice(start + 1, start + 6).toLowerCase();
    return unicodeMarker === "u000a" ||
        unicodeMarker === "u000d" ||
        unicodeMarker === "u2028" ||
        unicodeMarker === "u2029"
        ? 6
        : 0;
}
function looksLikeRelativeStackLocation(token) {
    if (token.length < 6 || token.length > 2048)
        return false;
    const lastForwardSlash = token.lastIndexOf("/");
    const lastBackslash = token.lastIndexOf("\\");
    const lastSeparator = Math.max(lastForwardSlash, lastBackslash);
    if (lastSeparator === token.length - 1)
        return false;
    const lineSeparator = findNumericLineSuffixStart(token);
    if (lineSeparator < 0)
        return false;
    const queryIndex = token.indexOf("?", lastSeparator + 1);
    const fragmentIndex = token.indexOf("#", lastSeparator + 1);
    const metadataIndexes = [queryIndex, fragmentIndex].filter((index) => index >= 0 && index < lineSeparator);
    const extensionEnd = metadataIndexes.length > 0 ? Math.min(...metadataIndexes) : lineSeparator;
    const dot = token.lastIndexOf(".", extensionEnd - 1);
    if (dot <= lastSeparator || dot === extensionEnd - 1)
        return false;
    const extension = token.slice(dot + 1, extensionEnd).toLowerCase();
    if (!SOURCE_EXT.includes(extension))
        return false;
    return true;
}
function looksLikeUrlStackLocation(token) {
    if (token.length < 12 || token.length > 2048)
        return false;
    const lower = token.toLowerCase();
    if (!lower.startsWith("http://") && !lower.startsWith("https://"))
        return false;
    return findNumericLineSuffixStart(token) > 0;
}
function hasNumericLineSuffix(value, separator) {
    if (value.charCodeAt(separator) !== 0x3a)
        return false;
    let index = separator + 1;
    if (!isAsciiDigit(value.charCodeAt(index)))
        return false;
    while (index < value.length && isAsciiDigit(value.charCodeAt(index)))
        index++;
    if (index === value.length)
        return true;
    if (value.charCodeAt(index) !== 0x3a)
        return false;
    index++;
    if (!isAsciiDigit(value.charCodeAt(index)))
        return false;
    while (index < value.length && isAsciiDigit(value.charCodeAt(index)))
        index++;
    return index === value.length;
}
function findNumericLineSuffixStart(value, fromIndex = 0) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon < fromIndex || !hasNumericLineSuffix(value, lastColon))
        return -1;
    const previousColon = value.lastIndexOf(":", lastColon - 1);
    if (previousColon >= fromIndex && hasNumericLineSuffix(value, previousColon))
        return previousColon;
    return lastColon;
}
function isNodeModulePathCode(code) {
    return (isAsciiAlphaNumeric(code) || code === 0x2e || code === 0x2f || code === 0x5f || code === 0x2d);
}
function looksLikeNodeStackLocation(token) {
    if (token.length < 10 || token.length > 2048 || !token.startsWith("node:"))
        return false;
    const lineSeparator = findNumericLineSuffixStart(token, 5);
    if (lineSeparator <= 5)
        return false;
    for (let index = 5; index < lineSeparator; index++) {
        if (!isNodeModulePathCode(token.charCodeAt(index)))
            return false;
    }
    return true;
}
function looksLikeEvalStackLocation(token) {
    return token.length <= 64 && token.startsWith("[eval]") && hasNumericLineSuffix(token, 6);
}
function findTrimmedTokenEnd(value, start) {
    return trimPathSpanEnd(value, start, findTokenEnd(value, start));
}
function isRecognizedStackPathAt(value, start, tokenEnd = findTrimmedTokenEnd(value, start)) {
    if (hasAbsoluteFileUriAt(value, start))
        return true;
    const token = value.slice(start, tokenEnd);
    return (looksLikeAbsolutePath(token) ||
        looksLikeRelativeStackLocation(token) ||
        looksLikeUrlStackLocation(token) ||
        looksLikeNodeStackLocation(token) ||
        looksLikeEvalStackLocation(token));
}
function isStackFrameLabel(value, start, end) {
    const label = value.slice(start, end).trim();
    if (label.length === 0 || label.length > 256)
        return false;
    if (!/^[A-Za-z_$<]/.test(label) || /[^A-Za-z0-9_$.[\]<>:/ -]/.test(label))
        return false;
    if (!/\s/.test(label))
        return true;
    return /^(?:async|new)\s+\S+$/.test(label) || /^\S+\s+\[as\s+\S+\]$/.test(label);
}
function skipAsyncStackPrefix(value, start) {
    if (value.slice(start, start + 5) !== "async" || !isWhitespace(value[start + 5]))
        return start;
    let locationStart = start + 6;
    while (locationStart < value.length && isWhitespace(value[locationStart]))
        locationStart++;
    return locationStart;
}
function isAggregateIndexLocationAt(value, start) {
    if (value.slice(start, start + 5) !== "index" || !isWhitespace(value[start + 5]))
        return false;
    let index = start + 6;
    while (index < value.length && isWhitespace(value[index]))
        index++;
    if (!isAsciiDigit(value.charCodeAt(index)))
        return false;
    while (index < value.length && isAsciiDigit(value.charCodeAt(index)))
        index++;
    while (index < value.length && isWhitespace(value[index]))
        index++;
    return value.charCodeAt(index) === 0x29;
}
function isRecognizedStackLocationWithLineAt(value, start, tokenEnd = findTrimmedTokenEnd(value, start)) {
    if (!isRecognizedStackPathAt(value, start, tokenEnd))
        return false;
    return findNumericLineSuffixStart(value.slice(start, tokenEnd)) >= 0;
}
function looksLikeStackFrameAt(value, atIndex, allowDirectPath) {
    if (value.slice(atIndex, atIndex + 2).toLowerCase() !== "at")
        return false;
    let labelStart = atIndex + 2;
    if (!isWhitespace(value[labelStart]))
        return false;
    while (labelStart < value.length && isWhitespace(value[labelStart]))
        labelStart++;
    labelStart = skipAsyncStackPrefix(value, labelStart);
    if (allowDirectPath && isRecognizedStackLocationWithLineAt(value, labelStart))
        return true;
    // Scan `(` hanya dalam jendela 256 karakter setelah label (linear-time).
    const openParenLimit = Math.min(value.length, labelStart + 257);
    let openParen = -1;
    for (let index = labelStart; index < openParenLimit; index++) {
        if (value.charCodeAt(index) === 0x28) {
            openParen = index;
            break;
        }
    }
    if (openParen < 0)
        return false;
    let pathStart = openParen + 1;
    while (pathStart < value.length && isWhitespace(value[pathStart]))
        pathStart++;
    return (isStackFrameLabel(value, labelStart, openParen) &&
        (isRecognizedStackLocationWithLineAt(value, pathStart) ||
            (allowDirectPath && isAggregateIndexLocationAt(value, pathStart))));
}
function looksLikeAtSignStackFrameAt(value, frameStart, tokenEnd = findTrimmedTokenEnd(value, frameStart)) {
    // Scan `@` hanya dalam jendela 256 karakter dan di dalam token (linear-time).
    const atSignLimit = Math.min(tokenEnd, frameStart + 257);
    let atSign = -1;
    for (let index = frameStart + 1; index < atSignLimit; index++) {
        if (value.charCodeAt(index) === 0x40) {
            atSign = index;
            break;
        }
    }
    if (atSign < 0)
        return false;
    return (isStackFrameLabel(value, frameStart, atSign) &&
        isRecognizedStackLocationWithLineAt(value, atSign + 1, tokenEnd));
}
function findSerializedStackFrameStart(value) {
    let tokenEnd = -1;
    for (let index = 0; index < value.length; index++) {
        const separatorLength = serializedLineSeparatorLengthAt(value, index);
        if (separatorLength === 0)
            continue;
        let frameStart = index + separatorLength;
        while (frameStart < value.length) {
            while (frameStart < value.length && isWhitespace(value[frameStart]))
                frameStart++;
            const adjacentSeparatorLength = serializedLineSeparatorLengthAt(value, frameStart);
            if (adjacentSeparatorLength === 0)
                break;
            frameStart += adjacentSeparatorLength;
        }
        // One token can hold many separators.
        if (frameStart >= tokenEnd)
            tokenEnd = findTrimmedTokenEnd(value, frameStart);
        if (looksLikeStackFrameAt(value, frameStart, true) ||
            looksLikeAtSignStackFrameAt(value, frameStart, tokenEnd)) {
            let separatorStart = index;
            while (separatorStart > 0 && value.charCodeAt(separatorStart - 1) === 0x5c) {
                separatorStart--;
            }
            return separatorStart;
        }
        // The other separators of this run lead to the same frame.
        index = frameStart - 1;
    }
    return -1;
}
function findInlineStackFrameStart(value) {
    let marker = value.indexOf(" at ");
    while (marker >= 0) {
        if (looksLikeStackFrameAt(value, marker + 1, false))
            return marker;
        marker = value.indexOf(" at ", marker + 4);
    }
    return -1;
}
function findInlineAtSignStackFrameStart(value) {
    let frameStart = 0;
    while (frameStart < value.length) {
        if (looksLikeAtSignStackFrameAt(value, frameStart)) {
            return frameStart > 0 && isWhitespace(value[frameStart - 1]) ? frameStart - 1 : frameStart;
        }
        const tokenEnd = findTokenEnd(value, frameStart);
        frameStart = tokenEnd;
        while (frameStart < value.length && isWhitespace(value[frameStart]))
            frameStart++;
    }
    return -1;
}
function physicalLineSeparatorLengthAt(value, start) {
    const code = value.charCodeAt(start);
    if (!isPhysicalLineSeparator(code))
        return 0;
    return code === 0x0d && value.charCodeAt(start + 1) === 0x0a ? 2 : 1;
}
function findPhysicalStackFrameStart(value) {
    for (let index = 0; index < value.length; index++) {
        const separatorLength = physicalLineSeparatorLengthAt(value, index);
        if (separatorLength === 0)
            continue;
        let frameStart = index + separatorLength;
        while (frameStart < value.length && isWhitespace(value[frameStart]))
            frameStart++;
        if (looksLikeStackFrameAt(value, frameStart, true) ||
            looksLikeAtSignStackFrameAt(value, frameStart)) {
            return index;
        }
        // The other separators of this run lead to the same frame.
        index = frameStart - 1;
    }
    return -1;
}
/** Strip only recognized physical, serialized, and inline JavaScript stack-frame tails. */
export function stripRecognizedErrorStackTail(value) {
    let firstToken = 0;
    while (firstToken < value.length &&
        isWhitespace(value[firstToken]) &&
        !isPhysicalLineSeparator(value.charCodeAt(firstToken)))
        firstToken++;
    const startsWithFrame =
        looksLikeStackFrameAt(value, firstToken, true) ||
            looksLikeAtSignStackFrameAt(value, firstToken)
            ? 0
            : -1;
    const candidates = [
        startsWithFrame,
        findPhysicalStackFrameStart(value),
        findSerializedStackFrameStart(value),
        findInlineStackFrameStart(value),
        findInlineAtSignStackFrameStart(value),
    ].filter((candidate) => candidate >= 0);
    if (candidates.length === 0)
        return value;
    return value.slice(0, Math.min(...candidates));
}
/**
 * Public exception messages remain fail-closed at the first physical line.
 * Provider passthroughs that require multiline capability wording use the
 * narrower recognized-frame helper above instead.
 */
export function stripErrorStackTail(value) {
    let firstLineEnd = value.length;
    for (let index = 0; index < value.length; index++) {
        if (isPhysicalLineSeparator(value.charCodeAt(index))) {
            firstLineEnd = index;
            break;
        }
    }
    return stripRecognizedErrorStackTail(value.slice(0, firstLineEnd));
}
/**
 * Redact absolute filesystem paths while preserving URLs, explicitly marked
 * API routes, and punctuation around determinable endpoints. Unequivocal
 * filesystem prefixes fail closed when an unquoted endpoint is ambiguous.
 */
/**
 * `[REDACTED]` is the marker an earlier sanitizer pass already wrote over a
 * credential. It is never part of a filesystem path, and a path span that grows
 * across it costs the operator the one piece of evidence that pass left behind:
 * "TLS request failed at /srv/…/client.ts:44:9 access_token=[REDACTED]"
 * collapsed to a bare "<path>", hiding *which* credential leaked.
 */
const REDACTION_MARKER = "[REDACTED]";
/** True when the token starting at `index` carries a redaction marker. */
function startsRedactedToken(value, index) {
    let end = index;
    while (end < value.length && !isWhitespace(value[end]))
        end++;
    // YurRouter's credential pass writes lowercase `[redacted]`; recognize the
    // marker case-insensitively so credential evidence after a path survives.
    return value.slice(index, end).toUpperCase().includes(REDACTION_MARKER);
}
export function redactErrorPaths(value) {
    const quotedPathsRedacted = redactQuotedAbsolutePaths(value);
    const pathSpansRedacted = redactUnquotedAbsolutePathSpans(quotedPathsRedacted);
    const parts = pathSpansRedacted.split(/(\s+)/);
    let previousToken = "";
    for (let index = 0; index < parts.length; index++) {
        const token = parts[index];
        if (isWhitespace(token))
            continue;
        parts[index] = redactAbsolutePathToken(token, isRouteContextToken(previousToken));
        previousToken = token;
    }
    return parts.join("");
}
