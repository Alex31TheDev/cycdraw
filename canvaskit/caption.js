"use strict";
/* global CanvasKitUtil:readonly, DiscordHttpClient:readonly, DiscordConstants:readonly */

// config
const maxWidth = 1000,
    maxHeight = 2048,
    maxHeightDelta = 20;

const minDelay = 20,
    defaultDelay = 100;

let showTimes = false;

// sources
const urls = {};

const tags = {
    ImageLoader: "ck_imageloader",
    CanvasKitUtil: "canvaskitutil",

    Cycdraw: "ck_cycdraw",
    GifEncoder: "ck_gifenc",

    DiscordHttpClient: "ck_discordhttpclient",
    Table: "ck_table"
};

const fonts = {
    futura: {
        url: "https://github.com/kelsanford/portfolio/raw/refs/heads/master/Fonts/futura/Futura%20Extra%20Black%20Condensed%20BT.ttf",
        tag: "ck_font_futura",
        buf_size: 38 * 1024
    },

    roboto: {
        url: "https://files.catbox.moe/fmh6l7.ttf",
        tag: /^ck_font_roboto\d+$/,
        buf_size: null
    },

    emojis: {
        url: "https://github.com/googlefonts/noto-emoji/raw/main/fonts/NotoColorEmoji.ttf",
        tag: /^ck_font_emoji\d+$/,
        buf_size: 10700 * 1024
    },

    customEmoji: {
        url: "https://files.catbox.moe/t4r4rf.ttf",
        tag: "ck_font_customemoji",
        buf_size: 2 * 1024
    }
};

// help
const showTimesOption = "--show-times";

const help = `Usage: \`%t ${tag.name} [--show-times] [url] <caption>\`
Captions the given image (from the message you answered or the URL)`;

// misc
const customEmojiRegex = /<(a?):(.+?):(\d+?)>/g,
    customEmojiReplacement = "\ue000";

const emojiExts = Object.freeze({
    animated: "gif",
    still: "png"
});

// classes
const DiscordEndpoints = Object.freeze({
    customEmoji: id => HttpUtil.joinUrl("emojis", id)
});

class FrameTiming {
    static normalize(delay) {
        return delay < minDelay ? defaultDelay : delay;
    }
}

class EmojiClip {
    constructor({ frames, delays }) {
        this.frames = frames;
        this.ends = [];

        let total = 0;

        for (const delay of delays) {
            total += FrameTiming.normalize(delay);
            this.ends.push(total);
        }

        this.duration = total;
    }

    get width() {
        return LoaderUtils.first(this.frames).width();
    }

    get height() {
        return LoaderUtils.first(this.frames).height();
    }

    get isAnimated() {
        return LoaderUtils.multiple(this.frames);
    }

    indexAt(time) {
        const pos = time % this.duration;
        return this.ends.findIndex(end => pos < end);
    }

    imageAt(time) {
        return this.frames[this.indexAt(time)];
    }

    nextChange(time) {
        return time - (time % this.duration) + this.ends[this.indexAt(time)];
    }

    delete() {
        for (const frame of this.frames) {
            frame.delete();
        }
    }
}

class SliceWriter {
    constructor(image, headerHeight) {
        this.gif = gifenc.GIFEncoder();
        this.image = image;

        this.headerSize = 4 * image.width * headerHeight;
        this.shown = null;
    }

    get header() {
        return this.image.pixels.subarray(0, this.headerSize);
    }

    writeFull(delay) {
        const { pixels, width, height } = this.image,
            palette = gifenc.quantize(pixels, 256);

        this.gif.writeFrame(gifenc.applyPalette(pixels, palette), width, height, { palette, delay });
        this.shown = this.header.slice();
    }

    writeDelta(delay) {
        const { width, height } = this.image,
            header = this.header,
            palette = gifenc.quantize(header, 255),
            headerIndex = gifenc.applyPalette(header, palette);

        const transparentIndex = palette.length,
            index = new Uint8Array(width * height).fill(transparentIndex);

        for (let i = 0; i < headerIndex.length; i++) {
            if (this._isChanged(header, i)) index[i] = headerIndex[i];
        }

        this.gif.writeFrame(index, width, height, {
            palette: [...palette, [0, 0, 0]],
            transparent: true,
            transparentIndex,
            dispose: 1,
            delay
        });

        this.shown = header.slice();
    }

    finish() {
        this.gif.finish();
        return this.gif;
    }

    _isChanged(header, i) {
        const pos = 4 * i;

        return (
            header[pos] !== this.shown[pos] ||
            header[pos + 1] !== this.shown[pos + 1] ||
            header[pos + 2] !== this.shown[pos + 2] ||
            header[pos + 3] !== this.shown[pos + 3]
        );
    }
}

// globals

// input
let text;

// image
let image, width, height, isGif, isAnimated;
let originalWidth,
    originalHeight,
    imageOversized = false;

// fonts
let fontRanges;
let customEmojis, animatedEmojis, hasCustomEmojis;

// caption
let drawImageOpts;
let output;

// main
const main = (() => {
    // parse args and attachment
    let _parseArgs, _loadImage;

    function parseArgs() {
        initImageLoader();

        ({ text } = _parseArgs());
    }

    function loadImage() {
        ({ image, width, height, isGif } = _loadImage());

        originalWidth = width;
        originalHeight = height;
    }

    function loadAnimation() {
        isAnimated = isGif || !LoaderUtils.empty(animatedEmojis);

        if (isAnimated) {
            loadGifEncoder();
        }
    }

    // load libraries
    function initLoader() {
        util.loadLibrary = "none";

        if (util.env) {
            eval(util.fetchTag("canvaskitloader").body);
        } else {
            util.executeTag("canvaskitloader");
        }

        ModuleLoader.useDefault("tagOwner");
        ModuleLoader.enableCache = false;
    }

    function initImageLoader() {
        const imageLoaderConfig = {
            help,

            options: {
                [showTimesOption]: _ => (showTimes = true)
            },
            textName: "caption",
            requireImage: true,

            decodeLibrary: "canvaskit"
        };

        ({ parseArgs: _parseArgs, loadImage: _loadImage } = ModuleLoader.loadModuleFromTag(tags.ImageLoader, {
            scope: imageLoaderConfig,
            isolateGlobals: false
        }));
    }

    function loadCanvasKit() {
        loadLibrary("canvaskit");

        Benchmark.restartTiming("load_libraries");

        const CanvasKitUtil = ModuleLoader.loadModuleFromTag(tags.CanvasKitUtil);
        Patches.patchGlobalContext({ CanvasKitUtil });

        Benchmark.stopTiming("load_libraries");

        drawImageOpts = [CanvasKit.FilterMode.Linear, CanvasKit.MipmapMode.None];
    }

    function loadGifEncoder() {
        if (typeof globalThis.gifenc !== "undefined") return;
        Benchmark.restartTiming("load_libraries");

        loadLibrary("gifenc");
        loadLibrary("cycdraw");

        Benchmark.stopTiming("load_libraries");
    }

    function loadDiscordClient() {
        if (typeof globalThis.DiscordHttpClient !== "undefined") return;
        Benchmark.restartTiming("load_libraries");

        Benchmark.startTiming("load_discord_client");
        const DiscordHttpClient = ModuleLoader.loadModuleFromTag(tags.DiscordHttpClient);
        Benchmark.stopTiming("load_discord_client");

        Patches.patchGlobalContext({
            DiscordHttpClient,
            DiscordConstants: DiscordHttpClient.Constants
        });

        Benchmark.stopTiming("load_libraries");
    }

    function loadTableGen() {
        ModuleLoader.loadModuleFromTag(tags.Table);

        Benchmark.deleteLastCountTime("tag_fetch");
        Benchmark.deleteLastCountTime("module_load");
    }

    // load fonts
    function loadRanges() {
        Benchmark.startTiming("load_font_ranges");

        fontRanges = {
            emojis: LoaderUtils.parseRanges(
                "203C 2049 20E3 2122 2139 2194-2199 21A9-21AA 231A-231B 2328 23CF 23E9-23F3 23F8-23FA 24C2 25AA-25AB 25B6 25C0 25FB-25FE 2600-2604 260E 2611 2614-2615 2618 261D 2620 2622-2623 2626 262A 262E-262F 2638-263A 2640 2642 2648-2653 265F-2660 2663 2665-2666 2668 267B 267E-267F 2692-2697 2699 269B-269C 26A0-26A1 26A7 26AA-26AB 26B0-26B1 26BD-26BE 26C4-26C5 26C8 26CE-26CF 26D1 26D3-26D4 26E9-26EA 26F0-26F5 26F7-26FA 26FD 2702 2705 2708-270D 270F 2712 2714 2716 271D 2721 2728 2733-2734 2744 2747 274C 274E 2753-2755 2757 2763-2764 2795-2797 27A1 27B0 27BF 2934-2935 2B05-2B07 2B1B-2B1C 2B50 2B55 3030 303D 3297 3299 1F004 1F0CF 1F170-1F171 1F17E-1F17F 1F18E 1F191-1F19A 1F1E6-1F1FF 1F201-1F202 1F21A 1F22F 1F232-1F23A 1F250-1F251 1F300-1F321 1F324-1F393 1F396-1F397 1F399-1F39B 1F39E-1F3F0 1F3F3-1F3F5 1F3F7-1F4FD 1F4FF-1F53D 1F549-1F54E 1F550-1F567 1F56F-1F570 1F573-1F57A 1F587 1F58A-1F58D 1F590 1F595-1F596 1F5A4-1F5A5 1F5A8 1F5B1-1F5B2 1F5BC 1F5C2-1F5C4 1F5D1-1F5D3 1F5DC-1F5DE 1F5E1 1F5E3 1F5E8 1F5EF 1F5F3 1F5FA-1F64F 1F680-1F6C5 1F6CB-1F6D2 1F6D5-1F6D7 1F6DC-1F6E5 1F6E9 1F6EB-1F6EC 1F6F0 1F6F3-1F6FC 1F7E0-1F7EB 1F7F0 1F90C-1F93A 1F93C-1F945 1F947-1F9FF 1FA70-1FA7C 1FA80-1FA89 1FA8F-1FAC6 1FACE-1FADC 1FADF-1FAE9 1FAF0-1FAF8 E0030-E0039 E0061-E007A E007F FE4E5-FE4EE FE82C FE82E-FE837"
            )
        };

        Benchmark.stopTiming("load_font_ranges");
    }

    const defaultFonts = ["futura"],
        loadedFonts = {};

    function loadFonts(names = []) {
        Benchmark.restartTiming("load_font");
        names = Array.from(new Set(defaultFonts.concat(names)));

        const fontData = [];

        for (const name of names) {
            if (name == null) continue;
            const fontInfo = fonts[name];

            if (typeof fontInfo === "undefined") {
                throw new CustomError(`Font ${name} not found`);
            }

            const url = fontInfo.url ?? null,
                tagName = fontInfo.tag ?? null;

            loadedFonts[name] ??= ModuleLoader.getModuleCode(url, tagName, FileDataTypes.binary, {
                encoded: true,
                buf_size: fontInfo.buf_size
            });

            fontData.push(loadedFonts[name]);
        }

        const fontMgr = CanvasKit.FontMgr.FromData(...fontData);

        Benchmark.stopTiming("load_font");
        return fontMgr;
    }

    // calc dimensions
    function calcFontSize(width) {
        let fontSize = width / 10;

        let margin = width / 25,
            availableSpace = width - 2 * margin;

        availableSpace = Math.round(availableSpace);
        return [fontSize, availableSpace];
    }

    function calcHeaderHeight(paragraph, fontSize) {
        const textWidth = paragraph.getMaxWidth(),
            textHeight = paragraph.getHeight();

        let headerHeight = fontSize + textHeight;
        headerHeight = Math.floor(headerHeight);

        return [textWidth, textHeight, headerHeight];
    }

    function calcClampedSize(width, height, totalHeight = 0, maxHeight) {
        let newWidth = width,
            newHeight = height;

        if (totalHeight > maxHeight) {
            const aspect = width / totalHeight,
                heightRatio = maxHeight / totalHeight;

            newWidth = Math.round(aspect * maxHeight);
            newHeight = Math.round(height * heightRatio);
        }

        if (width > maxWidth) {
            const aspect = height / width;

            newWidth = maxWidth;
            newHeight = Math.round(aspect * maxWidth);
        }

        return [newWidth, newHeight];
    }

    // custom emoji
    function extractCustomEmojis() {
        const emojis = [];

        customEmojiRegex.lastIndex = 0;
        let match;

        while ((match = customEmojiRegex.exec(text)) !== null) {
            const [flag, name, id] = match.slice(1),
                idx = match.index;

            emojis.push({ animated: !LoaderUtils.empty(flag), name, id, idx });

            text = LoaderUtils.replaceStringRange(text, customEmojiReplacement, idx, match[0].length);
            customEmojiRegex.lastIndex = idx + 1;
        }

        return emojis;
    }

    function fetchEmojiClip(client, emoji) {
        const ext = emoji.animated ? emojiExts.animated : emojiExts.still,
            data = client.getAsset(DiscordEndpoints.customEmoji(emoji.id), {
                size: DiscordConstants.allowedSizes[3],
                ext
            });

        return new EmojiClip(CanvasKitUtil.makeFramesFromEncoded(data));
    }

    function fetchCustomEmojis() {
        loadDiscordClient();

        const client = new DiscordHttpClient({ token: "" }),
            clips = {};

        Benchmark.startTiming("fetch_custom_emojis");

        for (const emoji of customEmojis) {
            clips[emoji.id] ??= fetchEmojiClip(client, emoji);
            emoji.clip = clips[emoji.id];

            emoji.srcRect = [0, 0, emoji.clip.width, emoji.clip.height];
            emoji.square = Math.abs(emoji.clip.width - emoji.clip.height) <= 2;
        }

        Benchmark.stopTiming("fetch_custom_emojis");
    }

    function loadCustomEmojis() {
        Benchmark.startTiming("load_custom_emojis");

        text = text.trim();
        customEmojis = extractCustomEmojis();
        hasCustomEmojis = !LoaderUtils.empty(customEmojis);

        if (hasCustomEmojis) fetchCustomEmojis();
        animatedEmojis = customEmojis.filter(emoji => emoji.clip.isAnimated);

        Benchmark.stopTiming("load_custom_emojis");
    }

    function deleteCustomEmojis() {
        for (const clip of new Set(customEmojis.map(emoji => emoji.clip))) {
            clip.delete();
        }
    }

    function getCustomEmojiRects(paragraph, textX, textY) {
        Benchmark.restartTiming("load_custom_emojis");

        for (const emoji of customEmojis) {
            const idx = emoji.idx;

            let rect = paragraph.getRectsForRange(
                idx,
                idx + 1,
                CanvasKit.RectHeightStyle.Tight,
                CanvasKit.RectWidthStyle.Tight
            )[0].rect;

            rect = rect.map((x, i) => (i % 2 === 0 ? textX + x : textY + x));
            emoji.fullRect = rect.map((x, i) => (i < 2 ? x - 1 : x + 1));

            const rect_w = rect[2] - rect[0];
            rect[1] = rect[3] - rect_w;

            rect[1] -= rect_w / 8;
            rect[3] -= rect_w / 8;

            emoji.destRect = new Float32Array(rect);
            emoji.rectWidth = rect_w;

            if (!emoji.square) {
                const ratio = emoji.clip.height / emoji.clip.width,
                    newHeight = ratio * rect_w;

                const mid_y = (rect[1] + rect[3]) / 2;
                rect[1] = mid_y - newHeight / 2;
                rect[3] = mid_y + newHeight / 2;

                emoji.centerRect = new Float32Array(rect);
            }
        }

        Benchmark.stopTiming("load_custom_emojis");
    }

    // caption
    function getParaStyle() {
        return new CanvasKit.ParagraphStyle({
            textStyle: {
                color: CanvasKit.BLACK
            },
            textAlign: CanvasKit.TextAlign.Center
        });
    }

    function getParagraph(text, availableSpace, paraStyle, fontMgr) {
        const builder = CanvasKit.ParagraphBuilder.Make(paraStyle, fontMgr);
        builder.addText(text);

        const paragraph = builder.build();
        paragraph.layout(availableSpace);

        return paragraph;
    }

    function layoutParagraph(text, paraStyle, fontMgr) {
        let fontSize, availableSpace, paragraph, headerHeight, totalHeight, textWidth, textHeight;

        const makeParagraph = () => {
            [width, height] = calcClampedSize(width, height, totalHeight, maxHeight);

            [fontSize, availableSpace] = calcFontSize(width);
            paraStyle.textStyle.fontSize = fontSize;

            paragraph?.delete();
            paragraph = getParagraph(text, availableSpace, paraStyle, fontMgr);

            [textWidth, textHeight, headerHeight] = calcHeaderHeight(paragraph, fontSize);
            totalHeight = height + headerHeight;
        };

        paraStyle.textStyle.fontFamilies = CanvasKitUtil.getFontFamilies(fontMgr);

        do {
            makeParagraph();
        } while (totalHeight - maxHeight > maxHeightDelta);

        if (width < originalWidth || height < originalHeight) imageOversized = true;

        const textX = (width - textWidth) / 2,
            textY = (headerHeight - textHeight) / 2;

        return [paragraph, headerHeight, totalHeight, textX, textY];
    }

    function loadUnresolvedFonts(paragraph, existing = {}, pre, post) {
        const unresolved = paragraph.unresolvedCodepoints();
        if (unresolved.length === 0) return;

        let foundRanges = Object.keys(fontRanges).filter(name =>
            unresolved.some(codepoint => LoaderUtils.isInRange(codepoint, fontRanges[name]))
        );
        if (foundRanges.length === 0) return;

        if (Array.isArray(existing.fonts)) {
            foundRanges = Array.from(new Set(existing.fonts.concat(foundRanges)));
        }

        if (typeof pre === "function") pre(existing.fontMgr, foundRanges);

        existing.fontMgr?.delete();
        const fontMgr = loadFonts(foundRanges);

        if (typeof post === "function") post(fontMgr, foundRanges);
        return fontMgr;
    }

    function prepareCaption() {
        const existingFonts = [hasCustomEmojis ? "customEmoji" : undefined];
        let fontMgr = loadFonts(existingFonts);

        Benchmark.startTiming("prepare_caption");

        const paraStyle = getParaStyle();
        let paragraph, headerHeight, totalHeight, textX, textY;

        const layout = () => {
            [paragraph, headerHeight, totalHeight, textX, textY] = layoutParagraph(text, paraStyle, fontMgr);
        };

        layout();

        loadUnresolvedFonts(
            paragraph,
            {
                fonts: existingFonts,
                fontMgr
            },

            _ => {
                Benchmark.stopTiming("prepare_caption");
            },
            mgr => {
                Benchmark.restartTiming("prepare_caption");

                fontMgr = mgr;
                layout();
            }
        );

        getCustomEmojiRects(paragraph, textX, textY);
        Benchmark.stopTiming("prepare_caption");

        return [fontMgr, paragraph, headerHeight, totalHeight, textX, textY];
    }

    function drawCaption(canvas, paragraph, textX, textY, time = 0) {
        canvas.clear(CanvasKit.WHITE);

        canvas.drawParagraph(paragraph, textX, textY);

        const blankPaint = new CanvasKit.Paint(),
            whitePaint = new CanvasKit.Paint();
        whitePaint.setColor(CanvasKit.WHITE);

        for (const emoji of customEmojis) {
            canvas.drawRect(emoji.fullRect, whitePaint);
            canvas.drawImageRectOptions(
                emoji.clip.imageAt(time),

                emoji.srcRect,
                emoji.square ? emoji.destRect : emoji.centerRect,

                ...drawImageOpts,
                blankPaint
            );
        }

        blankPaint.delete();
        whitePaint.delete();
    }

    function drawImageCanvas(canvas, headerHeight, totalHeight) {
        const blankPaint = new CanvasKit.Paint();

        const imgSrcRect = [0, 0, originalWidth, originalHeight],
            imgDestRect = [0, headerHeight, width, totalHeight];

        canvas.drawImageRectOptions(image, imgSrcRect, imgDestRect, ...drawImageOpts, blankPaint);

        blankPaint.delete();
    }

    function readCurrentFrame() {
        const framePixels = CanvasKitUtil.readImagePixels(image.makeImageAtCurrentFrame(), true),
            frame = Image.fromPixels(framePixels, originalWidth, originalHeight);

        if (imageOversized) frame.scale(width, height);
        return [frame, image.currentFrameDuration()];
    }

    function readStillFrame() {
        const surface = CanvasKit.MakeSurface(width, height),
            canvas = surface.getCanvas();

        canvas.clear(CanvasKit.WHITE);
        drawImageCanvas(canvas, 0, height);

        const pixels = CanvasKitUtil.readSurfacePixels(surface, true, CanvasKit.AlphaType.Opaque);
        return Image.fromPixels(pixels, width, height);
    }

    function getLoopDuration() {
        return Math.max(...animatedEmojis.map(emoji => emoji.clip.duration));
    }

    function* readSourceFrames() {
        const frameCount = isGif ? image.getFrameCount() : 1,
            isLooped = frameCount === 1 && !LoaderUtils.empty(animatedEmojis);

        for (let i = 0; i < frameCount; i++) {
            const [frame, delay] = isGif ? readCurrentFrame() : [readStillFrame(), 0];

            yield [frame, isLooped ? getLoopDuration() : FrameTiming.normalize(delay)];
            if (isGif) image.decodeNextFrame();
        }
    }

    function getSliceEnd(time, frameEnd) {
        const nextChange = Math.min(...animatedEmojis.map(emoji => emoji.clip.nextChange(time))),
            end = Math.min(frameEnd, Math.max(nextChange, time + minDelay));

        return frameEnd - end < minDelay ? frameEnd : end;
    }

    function getHeaderKey(time) {
        return animatedEmojis.map(emoji => emoji.clip.indexAt(time)).join();
    }

    function paintHeader(outImage, headerHeight, paragraph, textX, textY, time) {
        const surface = CanvasKit.MakeSurface(width, headerHeight),
            canvas = surface.getCanvas();

        drawCaption(canvas, paragraph, textX, textY, time);

        const pixels = CanvasKitUtil.readSurfacePixels(surface, true, CanvasKit.AlphaType.Opaque);
        outImage.blit(0, 0, Image.fromPixels(pixels, width, headerHeight));
    }

    function encodeAnimation(paragraph, headerHeight, totalHeight, textX, textY) {
        const outImage = new Image(width, totalHeight),
            writer = new SliceWriter(outImage, headerHeight);

        let time = 0,
            headerKey = null;

        for (const [frame, delay] of readSourceFrames()) {
            outImage.blit(0, headerHeight, frame);

            const frameEnd = time + delay;
            let isFirst = true;

            while (time < frameEnd) {
                const sliceEnd = getSliceEnd(time, frameEnd),
                    key = getHeaderKey(time);

                if (key !== headerKey) {
                    paintHeader(outImage, headerHeight, paragraph, textX, textY, time);
                    headerKey = key;
                }

                if (isFirst) writer.writeFull(sliceEnd - time);
                else writer.writeDelta(sliceEnd - time);

                isFirst = false;
                time = sliceEnd;
            }
        }

        return writer.finish();
    }

    function captionMain() {
        Benchmark.startTiming("caption_total");

        const [fontMgr, paragraph, headerHeight, totalHeight, textX, textY] = prepareCaption();

        Benchmark.startTiming("draw_image");

        if (isAnimated) {
            output = encodeAnimation(paragraph, headerHeight, totalHeight, textX, textY);
        } else {
            const surface = CanvasKit.MakeSurface(width, totalHeight),
                canvas = surface.getCanvas();

            drawCaption(canvas, paragraph, textX, textY);
            drawImageCanvas(canvas, headerHeight, totalHeight);

            output = surface;
        }

        Benchmark.stopTiming("draw_image");

        if (!isGif) image.delete();
        image = undefined;

        paragraph.delete();
        fontMgr.delete();
        deleteCustomEmojis();

        Benchmark.stopTiming("caption_total");
    }

    function sendOutput() {
        if (output == null) {
            throw new CustomError("No output");
        }

        const filename = `caption.${isAnimated ? "gif" : "png"}`;

        let imgBytes;

        if (isAnimated) {
            const gif = output;

            Benchmark.startTiming("encode_image");
            imgBytes = gif.bytes();
            Benchmark.stopTiming("encode_image");
        } else {
            const surface = output;

            Benchmark.startTiming("encode_image");
            imgBytes = CanvasKitUtil.encodeSurface(surface, null, null, true);
            Benchmark.stopTiming("encode_image");
        }

        output = undefined;

        if (enableDebugger) debugger;

        let out;
        if (showTimes) {
            loadTableGen();

            const table = Benchmark.getTable("heavy", 1, "load_total", "load_image", "caption_total", "encode_image");
            out = LoaderUtils.codeBlock(table);
        }

        msg.reply(out, {
            file: {
                name: filename,
                data: imgBytes
            }
        });
    }

    return () => {
        initLoader();
        parseArgs();
        loadCanvasKit();

        if (enableDebugger) debugger;

        loadImage();

        loadRanges();
        loadCustomEmojis();
        loadAnimation();

        captionMain();
        sendOutput();
    };
})();

try {
    // run main
    main();
} catch (err) {
    // output
    if (err instanceof ExitError) err.message;
    else throw err;
}
