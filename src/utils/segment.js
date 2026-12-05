// 把原文切成“句子”片段，用来做原文/译文的分句对齐高亮。
//
// 约定：splitSegments(text) 返回
//   { leading, chunks: [{ text, sep, start, end }] }
// 其中 leading 是原文开头的空白，chunks 按顺序拼回去（text + sep）就等于原文去掉 leading 之后的部分，
// start / end 是在**完整原文**里的字符偏移，方便把 textarea 的选区映射到句子。
//
// 切分规则：遇到句末标点（.!?。！？；;…）就断句，后面跟着的引号/括号归本句；
// 换行也断句；超长（超过 MAX_SEGMENT_CHARS）的句子再按空格/逗号切细，防止单句太长发不出去。

const END_PUNCT = /[.!?。！？；;…]/;
const CLOSERS = /["'”’）)\]】》」』]/;
const MAX_SEGMENT_CHARS = 500;

function pushChunk(chunks, leadOffset, start, text, sep) {
    if (text === '' && sep === '') {
        return;
    }
    chunks.push({
        text,
        sep,
        start: leadOffset + start,
        end: leadOffset + start + text.length,
    });
}

// 把超长句子按空格、逗号等再切开，切出来的片段 sep 为空
function splitLongText(text) {
    if (text.length <= MAX_SEGMENT_CHARS) {
        return [text];
    }
    const pieces = [];
    let rest = text;
    while (rest.length > MAX_SEGMENT_CHARS) {
        const window = rest.slice(0, MAX_SEGMENT_CHARS);
        let cut = Math.max(window.lastIndexOf(' '), window.lastIndexOf('，'), window.lastIndexOf(','));
        if (cut <= 0) {
            cut = MAX_SEGMENT_CHARS;
        } else {
            cut += 1;
        }
        pieces.push(rest.slice(0, cut));
        rest = rest.slice(cut);
    }
    if (rest !== '') {
        pieces.push(rest);
    }
    return pieces;
}

export function splitSegments(text) {
    if (typeof text !== 'string' || text === '') {
        return { leading: '', chunks: [] };
    }

    const leadingMatch = /^[ \t]*/.exec(text);
    const leading = leadingMatch ? leadingMatch[0] : '';
    const body = text.slice(leading.length);
    const leadOffset = leading.length;

    const chunks = [];
    let start = 0;
    let content = '';
    let i = 0;

    while (i < body.length) {
        const ch = body[i];
        content += ch;
        i += 1;

        let isEnd = false;
        if (END_PUNCT.test(ch)) {
            isEnd = true;
            // 句末标点后面的引号、括号属于这一句
            while (i < body.length && CLOSERS.test(body[i])) {
                content += body[i];
                i += 1;
            }
        }
        if (ch === '\n') {
            isEnd = true;
        }

        if (isEnd) {
            let sep = '';
            while (i < body.length && /\s/.test(body[i])) {
                sep += body[i];
                i += 1;
            }
            for (const piece of splitLongText(content)) {
                pushChunk(chunks, leadOffset, start, piece, '');
                start += piece.length;
            }
            if (chunks.length > 0 && sep !== '') {
                chunks[chunks.length - 1].sep += sep;
            }
            // 游标要跨过句子本体和后面的空白，否则下一句的偏移会错位
            start += sep.length;
            content = '';
        }
    }

    if (content !== '') {
        for (const piece of splitLongText(content)) {
            pushChunk(chunks, leadOffset, start, piece, '');
            start += piece.length;
        }
    }

    return { leading, chunks };
}

// 决定这次翻译能不能走“分句批量”通道。
// service 需要自己实现 translateSegments(texts, from, to, options)。
// 不支持、只有一句、或者太长，都退回整段翻译（不做高亮对齐）。
export function planSegments(service, text) {
    if (!service || typeof service.translateSegments !== 'function') {
        return null;
    }
    const limit = typeof service.batchLimit === 'number' ? service.batchLimit : 2000;
    const maxSegments = typeof service.batchMaxSegments === 'number' ? service.batchMaxSegments : 60;
    const { leading, chunks } = splitSegments(text);
    if (chunks.length < 2 || chunks.length > maxSegments || text.length > limit) {
        return null;
    }
    if (chunks.some((chunk) => chunk.text.trim() === '')) {
        return null;
    }
    return {
        leading,
        chunks,
        texts: chunks.map((chunk) => chunk.text.trim()),
    };
}

// 把逐句译文按原来的空白拼回一整段，同时算出每句在译文里的位置，
// 用于“框选原文某句 → 译文对应句高亮”（反向同理）。
// 返回 { text, segments: [{ srcStart, srcEnd, tgtStart, tgtEnd }] }
// srcStart/srcEnd 是在原始原文里的偏移，tgtStart/tgtEnd 是在 text 里的偏移。
export function buildAlignedText(plan, parts) {
    if (!plan || !Array.isArray(parts) || parts.length !== plan.chunks.length) {
        return null;
    }
    let text = '';
    const segments = [];
    for (let i = 0; i < plan.chunks.length; i++) {
        const part = String(parts[i] ?? '').trim();
        const tgtStart = text.length;
        text += part;
        segments.push({
            srcStart: plan.chunks[i].start,
            srcEnd: plan.chunks[i].end,
            tgtStart,
            tgtEnd: text.length,
        });
        text += plan.chunks[i].sep;
    }
    return { text: text.trimEnd(), segments };
}

// 只取拼好的整段文本（复制、历史记录、朗读用）
export function joinSegments(plan, parts) {
    const aligned = buildAlignedText(plan, parts);
    return aligned === null ? null : aligned.text;
}
