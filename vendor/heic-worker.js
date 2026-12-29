/* 고효율 사진(HEIC/HEIF) → 비트맵. 화면이 멈추지 않게 별도 스레드에서 돈다. 변환기: libheif 1.23.7 (LGPL-3.0, libheif-js) */
let lib = null;
async function getLib() {
  if (lib) return lib;
  if (!self.libheif) importScripts("libheif.js");
  const r = await fetch("libheif.wasm"); if (!r.ok) throw new Error("lib " + r.status);
  const m = await libheif({ wasmBinary: await r.arrayBuffer() });
  if (m.ready && m.ready.then) await m.ready;
  return (lib = m);
}
onmessage = async (e) => {
  const { id, buf } = e.data;
  let m; try { m = await getLib(); } catch (err) { postMessage({ id, err: "lib", msg: String((err && err.message) || err) }); return; }
  let imgs = [];
  try {
    imgs = new m.HeifDecoder().decode(new Uint8Array(buf));
    if (!imgs || !imgs.length) throw new Error("no image");
    const im = imgs.find((x) => x.is_primary && x.is_primary()) || imgs[0], w = im.get_width(), h = im.get_height();
    const out = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    await new Promise((ok, no) => im.display(out, (d) => (d ? ok() : no(new Error("decode")))));
    const bmp = await createImageBitmap(new ImageData(out.data, w, h));
    postMessage({ id, bmp }, [bmp]);
  } catch (err) { postMessage({ id, err: "decode", msg: String((err && err.message) || err) }); }
  finally { (imgs || []).forEach((x) => { try { x.free(); } catch (e2) {} }); }
};
