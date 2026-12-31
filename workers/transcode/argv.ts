// buildArgv: the only code that knows how each backend encodes (architecture §12, "specs say what, workers decide
// how"). Pure and snapshot-tested. Arguments come from the upstream ffmpeg docs (ffmpeg-filters, ffmpeg-codecs, the
// VAAPI and QSV wiki pages) and the vendors' guides (NVIDIA Video Codec SDK, Apple VideoToolbox). Never scale_npp,
// libfdk_aac or anything nonfree.
import type {
  Backend,
  FrameSpec,
  PrepareSpec,
  RepackSpec,
  SourceVideo,
  TranscodeSpec,
  TrickplaySpec,
} from "@catodi/transcode";

export class Unsupported extends Error {
  readonly code = "transcode.unsupported";
  readonly retryable = false;
}

/**
 * Where the tool reads and writes. `device` is the render node for VAAPI and QSV (one worker per node). `threads`
 * caps ffmpeg's decoder and encoder threads (the container's CPU quota, `cpuQuota`); left out, ffmpeg takes one per
 * host core.
 */
export type Io = {
  ffmpeg: string;
  input: string;
  outDir: string;
  device?: string;
  threads?: number;
  /** The burned-in subtitle's own file (a sidecar, `burnIn.source` mapped like the input). */
  sub?: string;
  /** An image sidecar's first timestamp (s, ffprobe's `start_time`): ffmpeg moves every input to start at 0. */
  subStartS?: number;
  /** The Matroska file's HEVC setup is a draft one (`draftHevc`): a copy needs it rewritten. */
  draftHevc?: boolean;
};

/** `-threads n` for the next input (decoder) or the output (encoders); nothing without a cap. */
const threads = (io: Pick<Io, "threads">) => (io.threads ? ["-threads", String(io.threads)] : []);

type Codec = "h264" | "hevc" | "av1";

export const ENCODER: Record<Backend, Partial<Record<Codec, string>>> = {
  cpu: { h264: "libx264", hevc: "libx265", av1: "libsvtav1" },
  vaapi: { h264: "h264_vaapi", hevc: "hevc_vaapi", av1: "av1_vaapi" },
  qsv: { h264: "h264_qsv", hevc: "hevc_qsv", av1: "av1_qsv" },
  nvenc: { h264: "h264_nvenc", hevc: "hevc_nvenc", av1: "av1_nvenc" },
  // Apple's VideoToolbox has no AV1 encoder.
  videotoolbox: { h264: "h264_videotoolbox", hevc: "hevc_videotoolbox" },
};

/**
 * Source codecs each backend decodes in hardware (Intel media driver tables, NVIDIA's NVDEC support matrix, Apple's
 * VideoToolbox). Anything else, and 10-bit H.264 everywhere, is decoded in software and uploaded.
 */
const HW_DECODE: Record<Backend, string[]> = {
  cpu: [],
  vaapi: ["h264", "hevc", "av1", "vp9", "vp8", "mpeg2video"],
  qsv: ["h264", "hevc", "av1", "vp9", "vp8", "mpeg2video"],
  nvenc: ["h264", "hevc", "av1", "vp9", "vp8", "mpeg2video", "mpeg4", "vc1"],
  videotoolbox: ["h264", "hevc", "av1", "vp9"],
};
const QSV_DECODER: Record<string, string> = {
  h264: "h264_qsv",
  hevc: "hevc_qsv",
  av1: "av1_qsv",
  vp9: "vp9_qsv",
  vp8: "vp8_qsv",
  mpeg2video: "mpeg2_qsv",
};

/** Hardware decode into GPU frames, which stay there for the backend's scaler (`hwScale`). */
const hwaccel = (b: "vaapi" | "nvenc" | "videotoolbox", node: string) =>
  b === "vaapi"
    ? ["-hwaccel", "vaapi", "-hwaccel_device", node, "-hwaccel_output_format", "vaapi"]
    : b === "nvenc"
      ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]
      : ["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"];

/** The backend's scaler on GPU frames; `format` the frames' layout after it (VideoToolbox keeps the decoder's). */
const hwScale = (b: "vaapi" | "nvenc" | "videotoolbox", w: number | string, h: number | string, format?: string) =>
  b === "vaapi"
    ? `scale_vaapi=w=${w}:h=${h}${format ? `:format=${format}` : ""}`
    : b === "nvenc"
      ? `scale_cuda=w=${w}:h=${h}${format ? `:format=${format}` : ""}`
      : `scale_vt=w=${w}:h=${h}`;

/** What the tone map has to do: nothing, a static HDR10 (PQ) base, HLG, or Dolby Vision 5 (needs the RPU). */
type Tone = "none" | "pq" | "hlg" | "dv5";

/**
 * Dolby Vision 7 and 8 carry a base layer that is tone-mapped as what it is, the RPU ignored: by its compatibility id
 * (PLAY-10) 4 is HLG (8.4, phone clips), 2 SDR (8.2, nothing to do), anything else PQ (8.1, 7). Profile 5 has no
 * compatible base: only libplacebo applies the RPU.
 */
export function toneOf(sv: SourceVideo | undefined, tonemap: boolean): Tone {
  if (!tonemap || !sv?.hdr) return "none";
  if (sv.hdr === "hlg") return "hlg";
  if (sv.hdr === "dv" && (sv.dvProfile === 5 || (sv.dvProfile === 10 && sv.dvCompat === 0))) return "dv5";
  if (sv.hdr === "dv" && sv.dvCompat === 4) return "hlg";
  if (sv.hdr === "dv" && sv.dvCompat === 2) return "none";
  return "pq";
}

/** Which tone maps each backend does; the self-test proves them before the server asks (`Capabilities.tonemap`). */
const TONES: Record<Backend, Tone[]> = {
  cpu: ["pq", "hlg"],
  vaapi: ["pq", "hlg", "dv5"],
  qsv: ["pq", "hlg", "dv5"],
  nvenc: ["pq", "hlg", "dv5"],
  videotoolbox: ["pq", "hlg", "dv5"],
};

/** Tags every output frame BT.709 SDR: encoders take the colour from the frames, and test patterns carry none. */
const SDR = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709";

/** The output's colour tags: SDR BT.709, or a kept HDR (PLAY-9) as BT.2020 with its transfer. */
const colourOf = (v: Encode) => (v.hdr ? hdrTags(v.hdr === "hlg" ? "hlg" : "pq") : SDR);

/**
 * HDR frames tagged as the tone map reads them: zscale finds no path from untagged primaries or matrix (some encodes
 * tag only the transfer; keyread's stream has no Colour element, so VP9 loses its transfer). HDR10, HLG and the DV
 * 7/8 bases are BT.2020.
 */
const hdrTags = (tone: "pq" | "hlg") =>
  `setparams=color_trc=${tone === "pq" ? "smpte2084" : "arib-std-b67"}:color_primaries=bt2020:colorspace=bt2020nc`;

/** The software chain (zscale + tonemap, from ffmpeg-filters); also the reference the self-test compares with. */
export function cpuChain(
  w: number,
  h: number,
  o: { deinterlace?: boolean; tone?: "none" | "pq" | "hlg"; format?: string },
): string[] {
  return [
    ...(o.deinterlace ? ["yadif"] : []),
    `scale=${w}:${h}`,
    ...(o.tone && o.tone !== "none"
      ? [
          hdrTags(o.tone),
          "zscale=t=linear:npl=100",
          "format=gbrpf32le",
          "zscale=p=bt709",
          "tonemap=tonemap=hable:desat=0",
          "zscale=t=bt709:m=bt709:r=tv",
        ]
      : []),
    `format=${o.format ?? "yuv420p"}`,
  ];
}

const placebo = (w: number, h: number) =>
  `libplacebo=w=${w}:h=${h}:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:tonemapping=auto:format=yuv420p`;

/**
 * libplacebo for an integrated GPU: bilinear, and without the extras that change nothing visible here (45 to 55 dB
 * against the full filter on three Dolby Vision 5 films). A UHD 770 makes 1080p from 4K at 2.9x this way, 1.2x with
 * everything on. The `format` behind it hands back software frames: as Vulkan frames Intel's driver (Mesa 25.0)
 * draws the YUV planes green.
 */
const placeboLight = (w: number, h: number) => [
  `${placebo(w, h)}:upscaler=bilinear:downscaler=bilinear:peak_detect=0:contrast_recovery=0`,
  "format=yuv420p",
];

/**
 * Filter escaping for a path inside a filter option (ffmpeg-filters "Notes on filtergraph escaping"): first the
 * option level (`\`, `'`, `:`), then the graph level (`\`, `'`, `[`, `]`, `,`, `;`).
 */
export const escapeFilterPath = (p: string) =>
  p.replace(/[\\':]/g, (c) => `\\${c}`).replace(/[\\'[\],;]/g, (c) => `\\${c}`);

type Plan = { input: string[]; chain: string[] };

/** Input options and filter chain for one backend; `soft` = software decode (and upload where the encoder needs it). */
type Encode = Exclude<TranscodeSpec["video"], { copy: true }>;

function plan(backend: Backend, spec: Pick<TranscodeSpec, "sourceVideo" | "burnIn">, v: Encode, io: Io): Plan {
  const sv = spec.sourceVideo;
  const tone = toneOf(sv, v.tonemap);
  // A kept HDR (PLAY-9) is 10-bit HEVC Main 10 with nothing tone-mapped.
  const ten = !!v.hdr;
  if (ten && (v.codec !== "hevc" || v.tonemap)) throw new Unsupported("HDR is kept only as HEVC without a tone map");
  const upload = ten ? "p010le" : "nv12";
  if (!TONES[backend].includes(tone) && tone !== "none")
    throw new Unsupported(`${backend} cannot tone-map ${tone === "dv5" ? "Dolby Vision profile 5" : tone}`);
  const deint = v.deinterlace;
  const { width: w, height: h } = v;
  const burn = spec.burnIn;
  const deep = (sv?.bitDepth ?? 8) > 8;
  const soft =
    !sv ||
    !HW_DECODE[backend].includes(sv.codec) ||
    (sv.codec === "h264" && deep) ||
    // The QSV path has no decoder for this codec name.
    (backend === "qsv" && !QSV_DECODER[sv.codec]);
  const node = io.device ?? "/dev/dri/renderD128";

  // Software frames, as for the CPU, then whatever the encoder needs.
  if (backend === "cpu" || soft) {
    const sw =
      tone === "dv5" || byPlacebo(backend, tone)
        ? [...(deint ? ["yadif"] : []), placebo(w, h)]
        : cpuChain(w, h, {
            deinterlace: deint,
            tone,
            ...(ten ? { format: backend === "cpu" ? "yuv420p10le" : "p010le" } : {}),
          });
    switch (backend) {
      case "vaapi":
        return {
          input: ["-init_hw_device", `vaapi=va:${node}`, "-filter_hw_device", "va"],
          chain: [...sw, `format=${upload}`, "hwupload"],
        };
      case "qsv":
        return {
          input: ["-init_hw_device", `vaapi=va:${node}`, "-init_hw_device", "qsv=qs@va", "-filter_hw_device", "qs"],
          chain: [...sw, `format=${upload}`, "hwupload=extra_hw_frames=64"],
        };
      default:
        // libx264, NVENC and VideoToolbox take software frames as they are.
        return { input: [], chain: sw };
    }
  }

  const gpu = gpuPlan(backend, sv, tone, ten, deint, w, h, node);
  // libplacebo's software frames are there already, before the upload `splitUpload` finds.
  if (!burn || (backend !== "nvenc" && byPlacebo(backend, tone))) return gpu;
  // A burn-in draws on software frames, but only at the output size: the GPU still decodes, scales and tone-maps
  // (a 4K HDR source decoded and tone-mapped on the CPU never made a first segment, PLAY-8), then the frames come
  // down for the overlay and go up again for VAAPI and QSV. libplacebo already hands back software frames.
  const down =
    backend === "nvenc" && tone !== "none"
      ? []
      : // VideoToolbox's scaler keeps the source's depth, and `hwdownload` takes only the format the frames have.
        ["hwdownload", `format=${backend === "videotoolbox" ? (deep ? "p010le" : "nv12") : upload}`];
  const chain = [...gpu.chain, ...down];
  if (backend === "vaapi")
    return {
      input: gpu.input.includes("-filter_hw_device")
        ? gpu.input
        : ["-init_hw_device", `vaapi=va:${node}`, "-filter_hw_device", "va", ...gpu.input],
      chain: [...chain, `format=${upload}`, "hwupload"],
    };
  if (backend === "qsv")
    return {
      input: [
        "-init_hw_device",
        `vaapi=va:${node}`,
        "-init_hw_device",
        "qsv=qs@va",
        "-filter_hw_device",
        "qs",
        ...gpu.input,
      ],
      chain: [...chain, `format=${upload}`, "hwupload=extra_hw_frames=64"],
    };
  return { input: gpu.input, chain };
}

/** The tone maps a backend has no filter of its own for: libplacebo (Vulkan) does them. */
const byPlacebo = (b: Backend, tone: Tone) =>
  tone === "dv5" || (b === "nvenc" ? tone !== "none" : tone === "hlg" && b !== "videotoolbox" && b !== "cpu");

/** Hardware decode, scale and tone map, with frames kept on the GPU (except libplacebo's tone maps). */
function gpuPlan(
  backend: Exclude<Backend, "cpu">,
  sv: SourceVideo,
  tone: Tone,
  ten: boolean,
  deint: boolean | undefined,
  w: number,
  h: number,
  node: string,
): Plan {
  const deep = (sv.bitDepth ?? 8) > 8;
  const upload = ten ? "p010le" : "nv12";
  // Intel: libplacebo reads VAAPI's own frames, scaled first (a quarter of a 4K picture's work); one Vulkan device on
  // the same render node, and only its small software frames go up again for the encoder.
  if ((backend === "vaapi" || backend === "qsv") && byPlacebo(backend, tone))
    return {
      input: [
        ...["-init_hw_device", `vaapi=va:${node}`],
        ...(backend === "qsv" ? ["-init_hw_device", "qsv=qs@va"] : []),
        ...["-init_hw_device", "vulkan=vk@va", "-filter_hw_device", "vk"],
        ...["-hwaccel", "vaapi", "-hwaccel_device", "va", "-hwaccel_output_format", "vaapi"],
      ],
      chain: [
        ...(deint ? ["deinterlace_vaapi"] : []),
        hwScale("vaapi", w, h, "p010"),
        ...placeboLight(w, h),
        "format=nv12",
        `hwupload=derive_device=${backend}${backend === "qsv" ? ":extra_hw_frames=64" : ""}`,
      ],
    };
  switch (backend) {
    case "vaapi": {
      const chain = [
        ...(deint ? ["deinterlace_vaapi"] : []),
        ...(tone === "pq"
          ? ["tonemap_vaapi=format=nv12:t=bt709:m=bt709:p=bt709", `scale_vaapi=w=${w}:h=${h}`]
          : [hwScale("vaapi", w, h, ten ? "p010" : "nv12")]),
      ];
      // VAAPI's HEVC decoder drops to software frames a few frames into some Dolby Vision files (HDR10+ metadata, an
      // enhancement layer: "hwaccel changed"), which the VAAPI chain cannot take (W3.10). The probe does not tell
      // those apart, so every Dolby Vision source is decoded in software and uploaded; the GPU still tone-maps.
      if (sv.hdr === "dv")
        return {
          input: ["-init_hw_device", `vaapi=va:${node}`, "-filter_hw_device", "va"],
          chain: [`format=${deep ? "p010le" : "nv12"}`, "hwupload", ...chain],
        };
      return { input: hwaccel("vaapi", node), chain };
    }
    case "qsv":
      return {
        input: [
          "-hwaccel",
          "qsv",
          "-qsv_device",
          node,
          "-hwaccel_output_format",
          "qsv",
          "-c:v",
          QSV_DECODER[sv.codec] as string,
        ],
        chain: [
          `vpp_qsv=w=${w}:h=${h}:format=${ten ? "p010" : "nv12"}${deint ? ":deinterlace=2" : ""}${
            tone === "pq" ? ":tonemap=1:out_color_matrix=bt709:out_color_primaries=bt709:out_color_transfer=bt709" : ""
          }`,
        ],
      };
    case "nvenc":
      return {
        input: hwaccel("nvenc", node),
        chain: [
          ...(deint ? ["yadif_cuda"] : []),
          // libplacebo runs on Vulkan with software frames in and out; NVENC uploads them again.
          ...(tone !== "none"
            ? ["hwdownload", `format=${deep ? "p010le" : "nv12"}`, placebo(w, h)]
            : // nv12: NVENC's own input layout, so no conversion pass.
              [hwScale("nvenc", w, h, upload)]),
        ],
      };
    case "videotoolbox":
      // Apple's scaler does not read the RPU: libplacebo does, over MoltenVK. Frames in shared memory cost it little.
      if (tone === "dv5") return { input: ["-hwaccel", "videotoolbox"], chain: placeboLight(w, h) };
      return {
        input: ["-init_hw_device", "videotoolbox=vt", "-filter_hw_device", "vt", ...hwaccel("videotoolbox", node)],
        chain: [
          // Which streams the chip decodes differs per Mac (the M4 refuses interlaced H.264, an M1 has no AV1), and
          // ffmpeg then hands over software frames: those are uploaded here, GPU frames pass through untouched.
          "format=nv12|p010le|videotoolbox_vld",
          "hwupload",
          ...(deint ? ["yadif_videotoolbox"] : []),
          `${hwScale("videotoolbox", w, h)}${tone !== "none" ? ":color_matrix=bt709:color_primaries=bt709:color_transfer=bt709" : ""}`,
        ],
      };
  }
}

/** Encoder options that keep a keyframe at every segment start (closed GOP, no extra scene-cut IDRs). */
function encoderOpts(backend: Backend, codec: Codec): string[] {
  if (backend === "cpu")
    return {
      h264: ["-preset", "veryfast", "-sc_threshold", "0"],
      hevc: ["-preset", "veryfast", "-x265-params", "scenecut=0:open-gop=0:log-level=error"],
      av1: ["-preset", "10", "-svtav1-params", "scd=0"],
    }[codec];
  if (backend === "nvenc") return ["-preset", "p4", "-forced-idr", "1"];
  // QSV turns a forced keyframe into a plain I frame, which the HLS muxer does not cut at: from a QSV-decoded HEVC
  // source, a 4 s clip to `h264_qsv` or `hevc_qsv` came out as one segment instead of two (n8.1.3, Arrow Lake, 28 Nov 2026).
  if (backend === "qsv") return ["-forced_idr", "1"];
  // VideoToolbox may open GOPs (HEVC on newer macOS); +cgop turns that off. It is a hardware-only encoder by default
  // (`allow_sw` 0), so a Mac without the encoder fails the probe instead of encoding slowly in software.
  if (backend === "videotoolbox") return ["-flags", "+cgop"];
  return [];
}

/** The encoder part of an encoded video: encoder, its options and the rate cap. */
function encodeOpts(backend: Backend, v: Encode): string[] {
  const enc = ENCODER[backend][v.codec];
  if (!enc) throw new Unsupported(`${backend} cannot encode ${v.codec}`);
  return [
    "-c:v",
    enc,
    ...encoderOpts(backend, v.codec),
    // Every HEVC encoder takes the profile by this name (ffmpeg-codecs); the colour comes from the frames' tags.
    ...(v.hdr ? ["-profile:v", "main10"] : []),
    "-b:v",
    `${v.bitrateKbps}k`,
    // SVT-AV1 takes a cap only with CRF; its VBR keeps near the target on its own.
    ...(enc === "libsvtav1" ? [] : ["-maxrate", `${v.bitrateKbps}k`, "-bufsize", `${v.bitrateKbps * 2}k`]),
  ];
}

/**
 * HEVC in MP4 or fMP4 as `hvc1` (parameter sets in the sample description): Apple's HLS authoring spec 1.10 asks for
 * it over ffmpeg's default `hev1`, and AVFoundation does not play `hev1` (PLAY-11). Encoded or copied alike.
 */
const hvc1 = (spec: Pick<TranscodeSpec, "video" | "sourceVideo">) =>
  ("copy" in spec.video ? spec.sourceVideo?.codec : spec.video.codec) === "hevc" ? ["-tag:v", "hvc1"] : [];

/** Audio map and codec for each track, as `-map 0:a:n` plus per-output-stream options. */
function audioOpts(tracks: TranscodeSpec["audio"][]): string[] {
  return tracks.flatMap((a, i) => [
    "-map",
    `0:a:${a.track}?`, // `?`: a source without audio (a silent film) maps none
    ...("copy" in a
      ? [`-c:a:${i}`, "copy"]
      : [`-c:a:${i}`, a.codec, `-ac:a:${i}`, String(a.channels), `-b:a:${i}`, `${a.bitrateKbps}k`]),
  ]);
}

/**
 * A copied video stream. ffmpeg 7's MP4 muxer (progressive and fMP4 HLS alike) writes the Dolby Vision configuration
 * box (dvcC/dvvC) only at `-strict unofficial`; without it a DV 8.1 copy plays as plain HDR10 (C1-4, checked with
 * ffprobe on a DV 8.1 source, 28 Nov 2026). Looser than the default, so nothing else is refused by it. Not for
 * profile 7: the decision copies it to devices without profile 7 as its HDR10 base (playback-decision `rangeFor`),
 * and a dvcC naming profile 7 makes a DV player (ExoPlayer) look for a profile 7 decoder it lacks instead of HEVC.
 */
const copyVideo = (sv: SourceVideo | undefined, io: Io) => [
  "-map",
  "0:V:0",
  "-c:v",
  "copy",
  ...(sv?.dvProfile === 7 ? [] : ["-strict", "unofficial"]),
  // As Annex B the parameter sets come out plain, and the muxer writes a proper hvcC from them.
  ...(io.draftHevc ? ["-bsf:v", "hevc_mp4toannexb"] : []),
];

/**
 * ffmpeg argv for a prepare job: one progressive MP4 `prepared.mp4` (moov up front, so a player starts before the
 * end arrives), the first audio track default. Language tags come from the source's stream metadata, which ffmpeg
 * copies. `-stats_period` keeps `time=` on stderr frequent enough for the progress the heartbeats carry.
 */
export function prepareArgv(backend: Backend, spec: PrepareSpec, io: Io): string[] {
  const v = spec.video;
  let input: string[] = [];
  let video: string[];
  if ("copy" in v) video = copyVideo(spec.sourceVideo, io);
  else {
    const opts = encodeOpts(backend, v);
    const p = plan(backend, spec, v, io);
    input = p.input;
    video = ["-map", "0:V:0", "-vf", [...p.chain, colourOf(v)].join(","), "-fps_mode", "passthrough", ...opts];
  }
  return [
    io.ffmpeg,
    "-hide_banner",
    "-y",
    "-stats_period",
    "2",
    ...input,
    ...threads(io),
    "-i",
    io.input,
    ...video,
    ...hvc1(spec),
    ...threads(io),
    ...audioOpts(spec.audio),
    ...spec.audio.flatMap((_, i) => [`-disposition:a:${i}`, i === 0 ? "default" : "0"]),
    "-sn",
    "-dn",
    "-map_chapters",
    "-1",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    `${io.outDir}/prepared.mp4`,
  ];
}

/**
 * A film of a disc image as ffmpeg's (and ffprobe's) input. Always with its playlist: ffmpeg's own pick was a
 * 13-minute extra on a real disc. The long look at the start finds sound tracks that begin late.
 */
export const discInput = (path: string, playlist: number) => [
  ...["-analyzeduration", "30M", "-probesize", "200M"],
  ...["-playlist", String(playlist), "-i", `bluray:${path}`],
];

/** ffmpeg argv for a repack job: `tracks` name the input's streams by index, in the order they go into the file. */
export function repackArgv(
  playlist: number,
  tracks: (RepackSpec["tracks"][number] & { index: number })[],
  out: string,
  io: Pick<Io, "ffmpeg" | "input" | "threads">,
): string[] {
  const nth = { video: 0, audio: 0, subtitle: 0 };
  return [
    ...[io.ffmpeg, "-hide_banner", "-y", "-stats_period", "2", "-fflags", "+genpts"],
    ...discInput(io.input, playlist),
    ...tracks.flatMap((t) => ["-map", `0:${t.index}`]),
    ...["-c", "copy"],
    ...tracks.flatMap((t) => {
      const n = nth[t.kind]++;
      const spec = `${t.kind[0]}:${n}`;
      return [
        // The disc's first sound track plays first; no subtitle comes up by itself.
        ...[`-disposition:${spec}`, n === 0 && t.kind !== "subtitle" ? "default" : "0"],
        ...(t.pcm ? [`-c:${spec}`, "flac"] : []),
        ...(t.lang ? [`-metadata:s:${spec}`, `language=${t.lang}`] : []),
      ];
    }),
    ...["-max_muxing_queue_size", "4096", "-default_mode", "passthrough", "-f", "matroska", out],
  ];
}

/** ffmpeg argv that decodes a few pictures at `atS` and prints how many it got (`frame=`). */
export const lookArgv = (file: string, atS: number, io: Pick<Io, "ffmpeg" | "threads">) => [
  ...[io.ffmpeg, "-hide_banner", "-nostdin", ...threads(io), "-ss", atS.toFixed(3), "-i", file],
  ...["-map", "0:v:0", "-frames:v", "10", "-f", "null", "-"],
];

/** ffmpeg argv for a live job: CMAF/fMP4 HLS segments `seg_00000.m4s` plus `init.mp4` in `outDir`. */
export function buildArgv(backend: Backend, spec: TranscodeSpec, io: Io): string[] {
  const v = spec.video;
  const burn = spec.burnIn;
  const gops = "copy" in v && spec.cuts?.length ? spec.cuts : undefined;
  const start = gops ? copyStart(gops, spec.startSegment) : spec.startSegment * spec.segmentS;
  if ("copy" in v && burn) throw new Unsupported("a burned-in subtitle needs the video encoded");
  let input: string[] = [];
  let video: string[];
  const off = (spec.audioOffsetMs ?? 0) / 1000;
  // A copied sound track cannot be filtered: its offset comes from a second reading of the file, shifted.
  const shifted = off !== 0 && "copy" in spec.audio;
  // A sidecar to burn in is read as an input of its own, after the file (and its shifted second reading).
  const side = burn?.source && io.sub ? io.sub : undefined;
  const subIn = side ? `${shifted ? 2 : 1}:s:0` : `0:s:${burn?.track ?? 0}`;
  const canvas =
    burn?.image && burn.canvas ? ["-canvas_size", `${burn.canvas.width}x${burn.canvas.height}`] : undefined;
  if ("copy" in v) video = copyVideo(spec.sourceVideo, io);
  else {
    const opts = encodeOpts(backend, v);
    const p = plan(backend, spec, v, io);
    input = p.input;
    const full = [...p.chain, colourOf(v)];
    let graph: string[];
    if (burn?.image) {
      // Image subtitles (PGS, VobSub) come as a bitmap stream: scaled to the output and overlaid on the finished
      // picture. Text ones are drawn by libass at the output size.
      // ffmpeg repeats the subtitle picture once per packet read from the file (its sub2video heartbeat): with TrueHD
      // (1200 packets/s) every copy was scaled at full size and queued, 0.05x speed and 1 GB in a 1 GB worker
      // (TV-N5). `fps` thins them to a steady rate first; a subtitle shows within 1/24 s of its time.
      // The picture's canvas covers the stored frame (a DVD's 720x576), but a cropped film's PGS keeps the disc's
      // 1920x1080 over a 1920x804 picture: scaled as the picture was, so its text keeps its shape, and laid on the
      // bottom edge, so a line in the cut-off bar still shows (decision 29). Its top then falls off the picture.
      const sv = spec.sourceVideo;
      const fit =
        sv?.width && sv.height ? `iw*${v.width}/${sv.width}:ih*${v.height}/${sv.height}` : `${v.width}:${v.height}`;
      const [pre, post] = splitUpload(full);
      graph = [
        "-filter_complex",
        `[0:V:0]${pre.join(",")}[b];[${subIn}]fps=24,scale=${fit}[s];[b][s]overlay=x=(W-w)/2:y=H-h:eof_action=pass${
          // overlay draws in 8-bit 4:2:0 unless told otherwise (ffmpeg-filters); a kept HDR stays 10-bit.
          v.hdr ? ":format=yuv420p10" : ""
        }${post.length ? `,${post.join(",")}` : ""}[v]`,
        "-map",
        "[v]",
      ];
    } else if (burn) {
      const [pre, post] = splitUpload(full);
      // libass picks cues by frame PTS, and `-ss` before `-i` restarts them at 0: shift them back to file time
      // around the filter, or a seek shows the cues from the start of the file.
      const subs = side
        ? `subtitles=filename=${escapeFilterPath(side)}`
        : `subtitles=filename=${escapeFilterPath(io.input)}:si=${burn.track}`;
      const timed = start ? [`setpts=PTS+${start}/TB`, subs, `setpts=PTS-${start}/TB`] : [subs];
      graph = ["-map", "0:V:0", "-vf", [...pre, ...timed, ...post].join(",")];
    } else graph = ["-map", "0:V:0", "-vf", full.join(",")];
    video = [
      ...graph,
      // Frames keep the source's timing: no duplicated or dropped frames (ffmpeg 7 duplicated the first one).
      "-fps_mode",
      "passthrough",
      ...opts,
      // Closed GOPs on a fixed cadence, so every segment starts with a keyframe and a seek is a segment request.
      "-force_key_frames",
      `expr:gte(t,n_forced*${spec.segmentS})`,
    ];
  }
  const ts = spec.segmentType === "ts";
  const seek = start ? ["-ss", String(start)] : [];
  return [
    io.ffmpeg,
    "-hide_banner",
    "-y",
    ...input,
    ...seek,
    ...(canvas && !side ? canvas : []),
    ...threads(io),
    "-i",
    io.input,
    ...(shifted ? [...seek, ...threads(io), "-itsoffset", String(off), "-i", io.input] : []),
    // An image sidecar is overlaid from its own input. ffmpeg starts every input at 0 and a seek on a .sup input
    // drops its pictures, so it is shifted instead: back to its own times, less the file's seek (measured, 7.0 and 8.1).
    ...(side && burn?.image
      ? [...(canvas ?? []), "-itsoffset", String(Math.round(((io.subStartS ?? 0) - start) * 1000) / 1000), "-i", side]
      : []),
    ...video,
    ...(ts ? [] : hvc1(spec)),
    ...threads(io),
    "-map",
    // `?`: a silent film has no audio stream, yet the target names track 0; ffmpeg then maps none.
    `${shifted ? 1 : 0}:a:${spec.audio.track}?`,
    ...("copy" in spec.audio
      ? ["-c:a", "copy"]
      : [
          // Sound that starts later than the picture (a stream start offset, common for E-AC-3 in MKV) is padded with
          // silence from 0, sound before 0 trimmed, and gaps inside filled (aresample, ffmpeg-filters): the fragments
          // then hold it at its real time, with no edit list a browser could drop (W8.3). The person's offset
          // shifts it first.
          "-af",
          `${off ? `asetpts=PTS${off > 0 ? "+" : "-"}${Math.abs(off)}/TB,` : ""}aresample=async=1:first_pts=0`,
          "-c:a",
          spec.audio.codec,
          "-ac",
          String(spec.audio.channels),
          "-b:a",
          `${spec.audio.bitrateKbps}k`,
        ]),
    "-sn",
    "-dn",
    // Segment timestamps continue from the seek point, so a restarted job fits the playlist written up front.
    ...(start ? ["-output_ts_offset", String(start)] : []),
    // Without frag_discont, fMP4 starts every track's fragment decode time at 0 and puts where the track really
    // starts (a seek's offset, sound that starts late) into init.mp4's edit list as an empty edit, which browsers
    // ignore: a far seek's segments landed at 0 (W3.10) and late sound played early (W8.3, Hobbit 2). frag_discont
    // writes each track's absolute decode time into every fragment instead.
    ...(ts ? [] : ["-hls_segment_options", "movflags=+frag_discont"]),
    "-f",
    "hls",
    "-hls_time",
    // A copied video (D19) is cut at every keyframe, so its segments are the source's GOPs, as the playlist says.
    gops ? "0.001" : String(spec.segmentS),
    "-hls_segment_type",
    ts ? "mpegts" : "fmp4",
    "-hls_playlist_type",
    "vod",
    // temp_file: a segment appears under its name only when complete, so the server and the uploader never read half.
    "-hls_flags",
    "independent_segments+temp_file",
    "-start_number",
    String(spec.startSegment),
    ...(ts ? [] : ["-hls_fmp4_init_filename", "init.mp4"]),
    "-hls_segment_filename",
    `${io.outDir}/seg_%05d.${ts ? "ts" : "m4s"}`,
    // The server writes the real playlist up front; this one is ffmpeg's and is never served.
    `${io.outDir}/ffmpeg.m3u8`,
  ];
}

/**
 * Where a copy restarted at GOP `n` seeks (seconds). ffmpeg moves an input seek 3/23 s back when the video has
 * B-frames and lands on the keyframe at or before the target, so the target sits up to 0.3 s past the GOP's
 * keyframe, but never past half the GOP (measured on MKV and MP4). The same value is the output offset, so the
 * segments keep the source's times.
 */
// ponytail: two keyframes closer than ~0.4 s can still land one GOP early; check the restarted segment's start if
// such a source turns up.
export function copyStart(cuts: number[], n: number): number {
  if (n <= 0) return 0;
  const at = cuts[n] ?? cuts.at(-1) ?? 0;
  const next = cuts[n + 1] ?? at + 600;
  return Math.round(at + Math.min(300, (next - at) / 2)) / 1000;
}

/**
 * Splits a chain before its final upload step (`format=nv12,hwupload…`), so a burn-in goes on the finished software
 * frames. An upload before the last `hwdownload` only feeds the GPU's scaler.
 */
function splitUpload(chain: string[]): [string[], string[]] {
  const i = chain.findLastIndex((f) => f.startsWith("hwupload"));
  return i < chain.lastIndexOf("hwdownload") || i < 0 ? [chain, []] : [chain.slice(0, i - 1), chain.slice(i - 1)];
}

/**
 * Text subtitle tracks to WebVTT (`sub_<track>.vtt`) in one read of the file (PLAY-4: one read per track took 6 min
 * for a film on staging's NAS). A bad track fails the run; the job then runs each track on its own (`subtitleArgv`).
 */
export const subtitlesArgv = (tracks: number[], io: Io) => [
  io.ffmpeg,
  "-hide_banner",
  "-y",
  "-i",
  io.input,
  ...tracks.flatMap((t) => ["-map", `0:s:${t}`, "-c:s", "webvtt", "-f", "webvtt", `${io.outDir}/sub_${t}.vtt`]),
];

/**
 * One text subtitle track to WebVTT (`sub_<out>.vtt`, `out` the track unless given), so a bad track fails alone. A
 * sidecar file (PLAY-14) is its own input with track 0, and so is a track read from the index (subindex.ts), whose
 * times already have the original's start taken off (`copyts`: none taken off again).
 */
export const subtitleArgv = (track: number, io: Io, out = track, copyts = false) => [
  io.ffmpeg,
  "-hide_banner",
  "-y",
  ...(copyts ? ["-copyts"] : []),
  "-i",
  io.input,
  "-map",
  `0:s:${track}`,
  "-c:s",
  "webvtt",
  "-f",
  "webvtt",
  `${io.outDir}/sub_${out}.vtt`,
];

/**
 * Trickplay sprite sheets `sprite_00000.jpg`: one frame every `intervalS`, `width` wide, `cols` × `rows` per sheet.
 * Only keyframes are decoded (`-skip_frame nokey`: 10x faster, 28x less CPU), so each tick
 * shows the keyframe at or before it. The last picture is held to the end (`tpad`) and the ticks cut at
 * `trickTicks` (`trim`), so the ticks after the last keyframe are not lost. This path reads the whole file; with a
 * container index the job reads only the keyframes instead (`keyreadArgv`, keyread.ts).
 */
export const trickplayArgv = (
  spec: TrickplaySpec,
  io: Io,
  seconds = 0,
  tone: TrickTone = "none",
  every = false,
  gpu?: TrickGpu,
) => [
  io.ffmpeg,
  "-hide_banner",
  "-y",
  ...threads(io),
  // `every`: open-GOP H.264 (h264.ts), whose keyframes decoded alone come out out of order; every frame is decoded.
  ...(every ? [] : ["-skip_frame", "nokey"]),
  ...(gpu ? hwaccel(gpu.via, io.device ?? "/dev/dri/renderD128") : []),
  "-i",
  io.input,
  "-map",
  "0:V:0",
  "-an",
  "-sn",
  ...trickOutput(spec, io, seconds, tone, gpu),
];

/**
 * The same sheets from the keyframes keyread.ts feeds on stdin as Matroska, stamped with their times in the file
 * (`-copyts`: the filters see exactly the times the full read gives them, so they pick the same pictures).
 */
export const keyreadArgv = (spec: TrickplaySpec, io: Io, seconds: number, tone: TrickTone = "none", gpu?: TrickGpu) => [
  io.ffmpeg,
  "-hide_banner",
  "-y",
  ...threads(io),
  "-copyts",
  ...(gpu ? hwaccel(gpu.via, io.device ?? "/dev/dri/renderD128") : []),
  "-f",
  "matroska",
  "-i",
  "pipe:0",
  "-map",
  "0:V:0",
  ...trickOutput(spec, io, seconds, tone, gpu),
];

/** HDR sources are tone-mapped (PQ, HLG), or their sheets look grey and flat. */
export type TrickTone = "none" | "pq" | "hlg";

/**
 * Trickplay decoded on the GPU (`via`, QSV workers through VAAPI on the same node: the QSV decoders are libvpl's,
 * which ignore `-skip_frame`). `deep`: a 10-bit source, downloaded as P010 so the tone map keeps its precision.
 */
export type TrickGpu = { via: "vaapi" | "nvenc" | "videotoolbox"; deep: boolean };

/**
 * Whether trickplay decodes on this backend's GPU: a codec its decoder takes (`HW_DECODE`, as the live transcode),
 * 4:2:0 at 8 or 10 bits (no 10-bit H.264 anywhere). Anything else is decoded on the CPU, as without a GPU. Dolby
 * Vision never through VAAPI (QSV included): its HEVC decoder drops to software frames partway (`plan`'s note), and
 * the run would die after reading part of the file.
 */
export function trickGpu(backend: Backend, codec?: string, pixFmt?: string, dv = false): TrickGpu | undefined {
  if (backend === "cpu" || !codec || !HW_DECODE[backend].includes(codec)) return undefined;
  if (dv && (backend === "vaapi" || backend === "qsv")) return undefined;
  const deep = pixFmt === "yuv420p10le";
  if (!(deep || pixFmt === "yuv420p" || pixFmt === "yuvj420p") || (deep && codec === "h264")) return undefined;
  return { via: backend === "qsv" ? "vaapi" : backend, deep };
}

function trickOutput(spec: TrickplaySpec, io: Io, seconds: number, tone: TrickTone, gpu?: TrickGpu) {
  const ticks = trickTicks(seconds, spec.intervalS);
  // `start_time=0`: tick n is the picture at n·interval from the file's start, also when the video starts after the
  // sound (its first picture fills the ticks before); without it `fps` counts from the first picture, one tick off.
  const fps = `fps=1/${spec.intervalS}:start_time=0`;
  // JPEG is full range; mjpeg refuses limited-range input. The tone map runs on the small picture (cpuChain's).
  const scale =
    tone === "none"
      ? `scale=${spec.width}:-2:out_range=full`
      : `scale=${spec.width}:-2,${hdrTags(tone)},zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=full,format=yuvj420p`;
  // On the GPU: scaled there to the sheet's width, then downloaded; the CPU's scale then only makes it full range
  // (and the tone map runs on the small picture as before). The timestamps pass through untouched.
  const hw = gpu
    ? `${hwScale(gpu.via, spec.width, -2, gpu.via === "videotoolbox" ? undefined : gpu.deep ? "p010" : "nv12")},hwdownload,format=${gpu.deep ? "p010le" : "nv12"},`
    : "";
  return [
    // One sheet per tile filter output: no frames duplicated to a constant rate.
    "-fps_mode",
    "passthrough",
    "-vf",
    `${hw}${ticks > 0 ? `tpad=stop_mode=clone:stop_duration=${Math.ceil(seconds)},${fps},trim=end_frame=${ticks}` : fps},${scale},tile=${spec.cols}x${spec.rows}`,
    "-q:v",
    "5",
    "-start_number",
    "0",
    `${io.outDir}/sprite_%05d.jpg`,
  ];
}

/**
 * Ticks of a file `seconds` long: one every `intervalS` from 0 that starts at least half an interval before the end
 * (the container's duration runs a little past the picture when the sound ends later, as the full decode counted).
 */
export const trickTicks = (seconds: number, intervalS: number) =>
  seconds > 0 ? Math.max(1, Math.ceil(seconds / intervalS - 0.5)) : 0;

/** One frame: fast input seek to `atS`, scaled to `width` (JPEG is full range; mjpeg refuses limited-range input). */
// ponytail: HDR sources are not tone-mapped, so their frame looks flat; map it like the live job if anyone minds.
export const frameArgv = (spec: FrameSpec, io: Io) => [
  io.ffmpeg,
  "-hide_banner",
  "-y",
  ...threads(io),
  "-ss",
  String(spec.atS),
  "-i",
  io.input,
  "-map",
  "0:V:0",
  "-an",
  "-sn",
  "-frames:v",
  "1",
  "-vf",
  `scale=${spec.width}:-2:out_range=full`,
  "-q:v",
  "4",
  `${io.outDir}/frame.jpg`,
];
