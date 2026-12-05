import React, { useCallback, useLayoutEffect, useRef } from 'react';

// 带高亮背景的文本输入区。
//
// textarea 自己没法给“某几句”加背景色，所以这里叠两层：
//   底层 backdrop —— 与 textarea 完全相同的字体/行高/内边距，负责把整段文字真正画出来，
//                    需要高亮的部分套一层带背景色的 span；
//   上层 textarea —— 文字设成透明，只保留光标和选区，负责输入、选中、滚动。
// 两层滚动位置同步，看起来就是“textarea 里某几句被标黄了”。

function mergeRanges(value, ranges) {
    if (!Array.isArray(ranges) || ranges.length === 0) {
        return [];
    }
    const sorted = ranges
        .filter((r) => r && r.end > r.start)
        .map((r) => ({ start: Math.max(0, r.start), end: Math.min(value.length, r.end) }))
        .filter((r) => r.end > r.start)
        .sort((a, b) => a.start - b.start);

    const merged = [];
    for (const range of sorted) {
        const last = merged.at(-1);
        if (last && range.start <= last.end) {
            last.end = Math.max(last.end, range.end);
        } else {
            merged.push({ ...range });
        }
    }
    return merged;
}

function renderHighlighted(value, ranges) {
    const merged = mergeRanges(value, ranges);
    if (merged.length === 0) {
        return value;
    }
    const nodes = [];
    let cursor = 0;
    merged.forEach((range) => {
        if (range.start > cursor) {
            nodes.push(value.slice(cursor, range.start));
        }
        nodes.push(
            <span
                key={range.start}
                className='rounded-[2px]'
                style={{ backgroundColor: 'rgba(255, 196, 0, 0.42)' }}
            >
                {value.slice(range.start, range.end)}
            </span>
        );
        cursor = range.end;
    });
    if (cursor < value.length) {
        nodes.push(value.slice(cursor));
    }
    return nodes;
}

const HighlightTextarea = React.forwardRef(function HighlightTextarea(props, ref) {
    const {
        value,
        onChange,
        onKeyDown,
        onKeyUp,
        onSelect,
        onMouseUp,
        onBlur,
        readOnly,
        autoFocus,
        fontSize,
        ranges,
        className,
        rows,
        placeholder,
    } = props;

    const backdropRef = useRef(null);
    const innerRef = useRef(null);

    const setRefs = useCallback(
        (node) => {
            innerRef.current = node;
            if (typeof ref === 'function') {
                ref(node);
            } else if (ref) {
                ref.current = node;
            }
        },
        [ref]
    );

    // 让底层和 textarea 的排版完全一致；底层只负责画高亮底色，文字本身透明，
    // 真正给人看的文字仍由 textarea 来画（否则选中时的原生高亮会把文字盖掉）
    const syncBackdrop = useCallback(() => {
        const textarea = innerRef.current;
        const backdrop = backdropRef.current;
        if (!textarea || !backdrop) {
            return;
        }
        const style = window.getComputedStyle(textarea);
        backdrop.style.fontFamily = style.fontFamily;
        backdrop.style.fontSize = style.fontSize;
        backdrop.style.fontWeight = style.fontWeight;
        backdrop.style.letterSpacing = style.letterSpacing;
        backdrop.style.lineHeight = style.lineHeight;
        backdrop.style.paddingTop = style.paddingTop;
        backdrop.style.paddingBottom = style.paddingBottom;
        backdrop.style.paddingLeft = style.paddingLeft;
        backdrop.style.paddingRight = style.paddingRight;
        backdrop.style.borderWidth = style.borderWidth;
        backdrop.style.textAlign = style.textAlign;
        backdrop.style.color = 'transparent';
    }, []);

    useLayoutEffect(() => {
        syncBackdrop();
    });

    const handleScroll = () => {
        const textarea = innerRef.current;
        const backdrop = backdropRef.current;
        if (!textarea || !backdrop) {
            return;
        }
        backdrop.scrollTop = textarea.scrollTop;
        backdrop.scrollLeft = textarea.scrollLeft;
    };

    return (
        <div className='relative w-full'>
            <div
                ref={backdropRef}
                aria-hidden='true'
                className='absolute inset-0 overflow-hidden pointer-events-none select-none whitespace-pre-wrap break-words text-transparent'
                style={{ fontSize: `${fontSize}px` }}
            >
                {renderHighlighted(value ?? '', ranges)}
                {/* 末尾补一个换行，保证最后一行的高度和 textarea 对齐 */}
                {'\n'}
            </div>
            <textarea
                ref={setRefs}
                rows={rows}
                autoFocus={autoFocus}
                placeholder={placeholder}
                className={`relative w-full resize-none bg-transparent selection:bg-[rgba(59,130,246,0.35)] ${
                    className ?? ''
                }`}
                style={{ fontSize: `${fontSize}px` }}
                value={value}
                readOnly={readOnly}
                onChange={onChange}
                onKeyDown={onKeyDown}
                onKeyUp={onKeyUp}
                onSelect={onSelect}
                onMouseUp={onMouseUp}
                onBlur={onBlur}
                onScroll={handleScroll}
            />
        </div>
    );
});

export default HighlightTextarea;
