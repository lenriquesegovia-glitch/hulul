'use client';

import { useState } from 'react';
import type { Expense, ExpenseFile } from '@hulul/shared/dashboard';
import type { FileUpload } from '@hulul/shared/firebase';
import { MUESTRA } from '../AdminShell';

/**
 * Comprobantes del gasto: foto o PDF de la factura, del pago o de la liquidación de compra.
 * Las fotos se reducen en el navegador (máx. 2000 px, JPG) para que suban rápido desde el celular;
 * el servidor las guarda en Storage gastos/{id}/ y solo se ven desde el panel.
 */

const fb = () => import('@hulul/shared/firebase');
const errMsg = (e: unknown) => ((e as { message?: string }).message || 'No se pudo completar.').replace(/\s*\[\d{3}\]\s*$/, '');
const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_FILES = 6;
const ACCEPT = 'image/*,application/pdf';
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toLocaleString('es-EC', { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function toBase64(bytes: Uint8Array) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function shrinkPhoto(file: File): Promise<Blob> {
  let img: ImageBitmap | HTMLImageElement;
  try { img = await createImageBitmap(file); } catch {
    img = await new Promise<HTMLImageElement>((ok, bad) => {
      const el = new Image(); const url = URL.createObjectURL(file);
      el.onload = () => { URL.revokeObjectURL(url); ok(el); }; el.onerror = () => { URL.revokeObjectURL(url); bad(new Error('foto')); }; el.src = url;
    }).catch(() => { throw new Error(`No se pudo leer la foto «${file.name}». Tómala de nuevo o súbela en PDF.`); });
  }
  const k = Math.min(1, 2000 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * k); canvas.height = Math.round(img.height * k);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Este navegador no pudo preparar la foto.');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error('No se pudo preparar la foto.'))), 'image/jpeg', 0.85));
}

/** Prepara un archivo para subirlo: las fotos se convierten a JPG reducido; los PDF van tal cual. */
export async function fileToUpload(file: File): Promise<FileUpload> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const isImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
  if (!isPdf && !isImage) throw new Error(`«${file.name}» no es una foto ni un PDF.`);
  const blob = isPdf ? file : await shrinkPhoto(file);
  if (blob.size > MAX_BYTES) throw new Error(`«${file.name}» pesa más de 8 MB.`);
  return { fileName: file.name, contentType: isPdf ? 'application/pdf' : 'image/jpeg', content: toBase64(new Uint8Array(await blob.arrayBuffer())) };
}

/** Sube varios archivos a un gasto ya guardado, uno por uno. Devuelve los que no se pudieron subir. */
export async function uploadReceipts(id: string, files: File[], onStep?: (i: number) => void): Promise<{ done: ExpenseFile[]; failed: string[] }> {
  const done: ExpenseFile[] = []; const failed: string[] = [];
  for (let i = 0; i < files.length; i++) {
    onStep?.(i);
    try { done.push(await (await fb()).adminUploadExpenseFile(id, await fileToUpload(files[i]))); } catch (e) { failed.push(`${files[i].name}: ${errMsg(e)}`); }
  }
  return { done, failed };
}

/** Abre el comprobante en otra pestaña (la ventana se abre antes de descargar para que el navegador no la bloquee). */
async function openReceipt(g: Expense, c: ExpenseFile) {
  const w = window.open('', '_blank');
  try {
    const f = await (await fb()).adminExpenseFile(g.id, c.path);
    const bin = atob(f.content); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: f.contentType }));
    if (w) w.location.href = url;
    else { const a = document.createElement('a'); a.href = url; a.download = f.fileName; a.click(); }
  } catch (e) { w?.close(); throw e; }
}

/** Selector de archivos para el formulario (se suben al guardar el gasto). */
export function ReceiptPicker({ files, onChange, room }: { files: File[]; onChange: (f: File[]) => void; room: number }) {
  return (
    <div className="adm-field">
      Comprobante (foto o PDF de la factura)
      <div className="adm-bar" style={{ gap: 6 }}>
        {files.map((f, i) => (
          <span key={`${f.name}-${i}`} className="adm-chip" style={{ cursor: 'default' }}>📎 {f.name} <span className="muted">({kb(f.size)})</span>
            <button type="button" className="adm-x" style={{ fontSize: 14 }} aria-label={`Quitar ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}>×</button>
          </span>
        ))}
        {files.length < room && (
          <label className="adm-btn" style={{ cursor: 'pointer' }}>
            {files.length ? '+ Otro archivo' : 'Tomar foto o elegir archivo'}
            <input type="file" accept={ACCEPT} multiple hidden onChange={(e) => { onChange([...files, ...Array.from(e.target.files ?? [])].slice(0, room)); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <span className="muted" style={{ fontSize: 12.5, fontWeight: 400 }}>Hasta {MAX_FILES} archivos por gasto. Las fotos se reducen solas para que suban rápido.</span>
    </div>
  );
}

/** Comprobantes en la ficha del gasto: ver, subir y quitar. */
export function Receipts({ g, canEdit, onChanged }: { g: Expense; canEdit: boolean; onChanged: () => void }) {
  const [list, setList] = useState<ExpenseFile[]>(g.comprobantes ?? []);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const nomina = g.origen === 'nomina';

  const add = async (files: File[]) => {
    if (!files.length) return;
    setErr('');
    if (MUESTRA) { setErr('En la muestra no se suben archivos.'); return; }
    const pick = files.slice(0, MAX_FILES - list.length);
    const { done, failed } = await uploadReceipts(g.id, pick, (i) => setBusy(pick.length > 1 ? `Subiendo ${i + 1} de ${pick.length}…` : 'Subiendo…'));
    setBusy('');
    if (done.length) { setList((l) => [...l, ...done]); onChanged(); }
    if (failed.length) setErr(`No se pudo subir: ${failed.join(' · ')}`);
  };
  const view = async (c: ExpenseFile) => {
    setErr('');
    if (MUESTRA) { setErr('En la muestra no hay archivos.'); return; }
    try { await openReceipt(g, c); } catch (e) { setErr(errMsg(e)); }
  };
  const remove = async (c: ExpenseFile) => {
    if (!window.confirm(`¿Quitar «${c.name}» de este gasto?`)) return;
    setErr(''); setBusy('Quitando…');
    try {
      if (MUESTRA) throw new Error('En la muestra no se guardan cambios.');
      await (await fb()).adminRemoveExpenseFile(g.id, c.path);
      setList((l) => l.filter((x) => x.path !== c.path)); onChanged();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(''); }
  };

  return (
    <div className="adm-card" style={{ padding: 12, display: 'grid', gap: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13.5 }}>Comprobantes{list.length ? ` (${list.length})` : ''}</b>
        {canEdit && list.length < MAX_FILES && (
          <label className="adm-btn" style={{ cursor: busy ? 'wait' : 'pointer' }} aria-disabled={!!busy}>
            {busy || (list.length ? '+ Subir otro' : 'Subir foto o PDF')}
            <input type="file" accept={ACCEPT} multiple hidden disabled={!!busy} onChange={(e) => { add(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          </label>
        )}
      </div>
      {list.length === 0 && (
        <span className="muted" style={{ fontSize: 13 }}>{nomina ? 'La nómina se sustenta con el rol de pagos.' : 'Todavía no tiene la foto o el PDF de la factura.'}</span>
      )}
      {list.map((c) => (
        <div key={c.path} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 140, fontSize: 13.5 }}>{c.type === 'application/pdf' ? '📄' : '🖼️'} {c.name} <span className="muted" style={{ fontSize: 12 }}>{kb(c.size)}</span></span>
          <button type="button" className="adm-btn" onClick={() => view(c)}>Ver</button>
          {canEdit && <button type="button" className="adm-btn" disabled={!!busy} onClick={() => remove(c)} style={{ color: 'var(--bad)' }}>Quitar</button>}
        </div>
      ))}
      {err && <div className="adm-err" role="alert">{err}</div>}
    </div>
  );
}
