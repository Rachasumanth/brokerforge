import crypto from 'node:crypto';
import type {
  BrokerChat,
  BrokerChatMessage,
  ChatAttachmentMeta,
  LLMImageAttachment,
} from '@brokerforge/shared';
import PDFDocument from 'pdfkit';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import mammoth from 'mammoth';
import PDFParser from 'pdf2json';

export interface IncomingAttachmentPayload {
  name: string;
  mimeType: string;
  sizeBytes?: number;
  dataBase64?: string;
  textContent?: string;
}

export interface ParsedAttachmentBundle {
  metas: ChatAttachmentMeta[];
  imagesForLlm: LLMImageAttachment[];
  documentTextContext: string;
}

const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
const MAX_EXTRACTED_CHARS_PER_FILE = 12_000;

function stripUnsafeText(raw: string): string {
  return raw.replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim();
}

function decodeBase64Data(raw: string): Buffer {
  const cleaned = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  return Buffer.from(cleaned, 'base64');
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const parser = new PDFParser(null, true);
    const timer = setTimeout(() => reject(new Error('PDF text extraction timed out')), 10_000);

    parser.on('pdfParser_dataError', (errData: unknown) => {
      clearTimeout(timer);
      const msg =
        errData && typeof errData === 'object' && 'parserError' in errData
          ? String((errData as { parserError: unknown }).parserError)
          : String(errData);
      reject(new Error(msg));
    });

    parser.on('pdfParser_dataReady', (pdfData: unknown) => {
      clearTimeout(timer);
      try {
        const rawText =
          typeof (parser as unknown as { getRawTextContent?: () => string }).getRawTextContent ===
          'function'
            ? (parser as unknown as { getRawTextContent: () => string }).getRawTextContent()
            : '';
        if (rawText && rawText.trim().length > 0) {
          resolve(stripUnsafeText(rawText));
          return;
        }
        const pages =
          (pdfData as { Pages?: Array<{ Texts?: Array<{ R?: Array<{ T?: string }> }> }> })?.Pages ??
          [];
        const lines: string[] = [];
        for (const page of pages) {
          const words: string[] = [];
          for (const t of page.Texts ?? []) {
            for (const run of t.R ?? []) {
              if (run.T) {
                try {
                  words.push(decodeURIComponent(run.T));
                } catch {
                  words.push(run.T);
                }
              }
            }
          }
          if (words.length > 0) lines.push(words.join(' '));
        }
        resolve(stripUnsafeText(lines.join('\n\n')));
      } catch (err) {
        reject(err);
      }
    });

    parser.parseBuffer(buffer);
  });
}

export async function extractDocumentText(input: {
  name: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<string> {
  const lowerName = input.name.toLowerCase();
  const mime = input.mimeType.toLowerCase();

  if (
    mime === 'application/pdf' ||
    lowerName.endsWith('.pdf')
  ) {
    const text = await extractPdfText(input.buffer);
    return text.slice(0, MAX_EXTRACTED_CHARS_PER_FILE);
  }

  if (
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    const result = await mammoth.extractRawText({ buffer: input.buffer });
    return stripUnsafeText(result.value || '').slice(0, MAX_EXTRACTED_CHARS_PER_FILE);
  }

  return stripUnsafeText(input.buffer.toString('utf8')).slice(0, MAX_EXTRACTED_CHARS_PER_FILE);
}

function classifyAttachmentKind(name: string, mimeType: string): ChatAttachmentMeta['kind'] {
  const lower = name.toLowerCase();
  const mime = mimeType.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (
    lower.endsWith('.pdf') ||
    lower.endsWith('.docx') ||
    mime === 'application/pdf' ||
    mime.includes('wordprocessingml')
  ) {
    return 'document';
  }
  if (
    /\.(ts|tsx|js|jsx|py|rs|go|sol|sql|json|yaml|yml|toml|diff|patch|sh|css|html)$/i.test(lower)
  ) {
    return 'code';
  }
  return 'text';
}

export async function parseUploadedAttachments(
  items: IncomingAttachmentPayload[]
): Promise<ParsedAttachmentBundle> {
  const metas: ChatAttachmentMeta[] = [];
  const imagesForLlm: LLMImageAttachment[] = [];
  const docBlocks: string[] = [];

  for (const item of items.slice(0, 6)) {
    const name = item.name.trim().slice(0, 200) || 'attachment';
    const mimeType = item.mimeType.trim() || 'application/octet-stream';
    const kind = classifyAttachmentKind(name, mimeType);
    const id = crypto.randomBytes(6).toString('hex');

    if (kind === 'image') {
      const dataUrl =
        item.dataBase64 && item.dataBase64.startsWith('data:image/')
          ? item.dataBase64
          : item.dataBase64
            ? `data:${mimeType};base64,${item.dataBase64}`
            : '';
      if (!dataUrl) continue;

      const approxBytes = item.sizeBytes ?? Math.round((dataUrl.length * 3) / 4);
      if (approxBytes > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Image "${name}" exceeds 6 MB limit.`);
      }

      metas.push({
        id,
        name,
        mimeType,
        sizeBytes: approxBytes,
        kind: 'image',
        previewDataUrl: dataUrl,
        extractedTextSnippet: 'Attached image for multimodal analysis',
      });
      imagesForLlm.push({ name, mimeType, dataUrl });
      docBlocks.push(`[Image Attached: ${name} (${mimeType}, ${Math.round(approxBytes / 1024)} KB)]`);
      continue;
    }

    let extracted = '';
    let sizeBytes = item.sizeBytes ?? 0;

    if (typeof item.textContent === 'string' && item.textContent.trim().length > 0) {
      extracted = stripUnsafeText(item.textContent).slice(0, MAX_EXTRACTED_CHARS_PER_FILE);
      sizeBytes = sizeBytes || Buffer.byteLength(item.textContent, 'utf8');
    } else if (item.dataBase64) {
      const buf = decodeBase64Data(item.dataBase64);
      sizeBytes = buf.byteLength;
      if (sizeBytes > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Attachment "${name}" exceeds 6 MB limit.`);
      }
      extracted = await extractDocumentText({ name, mimeType, buffer: buf });
    }

    const snippet = extracted ? extracted.slice(0, 240) : '(binary or empty content)';
    metas.push({
      id,
      name,
      mimeType,
      sizeBytes,
      kind,
      extractedTextSnippet: snippet,
    });

    if (extracted) {
      docBlocks.push(`--- File: ${name} (${mimeType}) ---\n${extracted}`);
    } else {
      docBlocks.push(`[File Attached: ${name} (${mimeType}, no extractable text)]`);
    }
  }

  return {
    metas,
    imagesForLlm,
    documentTextContext: docBlocks.join('\n\n'),
  };
}

function summarizePayloadLines(payload: Record<string, unknown>): string[] {
  const lines: string[] = [];
  if (Array.isArray(payload.teasers) && payload.teasers.length > 0) {
    lines.push(`Matched Blind Vault Ideas (${payload.teasers.length}):`);
    for (const raw of payload.teasers as Array<Record<string, unknown>>) {
      lines.push(
        `  - [${String(raw.domain ?? '').toUpperCase()}] Fit ${Number(raw.fitScore ?? 0).toFixed(0)}% | Raw $${Number(raw.estimatedRawPriceUsd ?? 0)} | Unlock ${Number(raw.unlockCostCredits ?? 0)} Cr: ${String(raw.redactedTeaser ?? '')}`
      );
    }
  }
  const benchmark = payload.benchmark as Record<string, unknown> | undefined;
  if (benchmark?.brokerforge && benchmark?.upwork && benchmark?.cursorSolo) {
    const bf = benchmark.brokerforge as Record<string, unknown>;
    const up = benchmark.upwork as Record<string, unknown>;
    const cu = benchmark.cursorSolo as Record<string, unknown>;
    lines.push(
      `3-Way Benchmark (${String(benchmark.domain ?? '')} / ${String(benchmark.productTier ?? '')}): BrokerForge $${Number(bf.estimatedTotalUsd ?? 0)} (${Number(bf.estimatedTimelineDays ?? 0)}d, QA ${Number(bf.independentQaScore ?? 0)}/100) vs Upwork $${Number(up.estimatedTotalUsd ?? 0)} vs Cursor Solo $${Number(cu.estimatedTotalUsd ?? 0)}`
    );
  }
  const audit = payload.audit as Record<string, unknown> | undefined;
  if (audit) {
    lines.push(
      `Idea Audit Gate: Novelty ${Number(audit.noveltyScore ?? 0)}/100, Feasibility ${Number(audit.feasibilityScore ?? 0)}/100, Uniqueness ${Number(audit.semanticUniquenessScore ?? 0)}/100, Valuation $${Number(audit.rawIdeaValuationUsd ?? 0)}`
    );
  }
  if (Array.isArray(payload.tasks) && payload.tasks.length > 0) {
    lines.push(`Clean-Room Task Packets (${payload.tasks.length}):`);
    for (const t of payload.tasks as Array<Record<string, unknown>>) {
      lines.push(
        `  - [${String(t.taskKind ?? '').toUpperCase()} / ${String(t.requiredLevel ?? '')}] $${Number(t.bountyUsdc ?? 0)} USDC — ${String(t.title ?? '')}`
      );
    }
  }
  return lines;
}

export function exportChatToMarkdown(
  chat: BrokerChat,
  messages: BrokerChatMessage[],
  actorLabel: string
): string {
  const out: string[] = [
    `# ${chat.title}`,
    '',
    `- **Platform:** BrokerForge AI Broker`,
    `- **Actor:** ${actorLabel}`,
    `- **Created:** ${chat.createdAt}`,
    `- **Updated:** ${chat.updatedAt}`,
    `- **Turns:** ${messages.length}`,
    '',
    '---',
    '',
  ];

  for (const msg of messages) {
    const header =
      msg.role === 'user'
        ? `### You (${new Date(msg.createdAt).toLocaleString()})${msg.editedAt ? ' · edited' : ''}`
        : `### BrokerForge AI Broker${msg.providerUsed ? ` (${msg.providerUsed})` : ''} (${new Date(msg.createdAt).toLocaleString()})`;
    out.push(header, '');

    if (msg.attachments.length > 0) {
      out.push(
        `**Attachments:** ${msg.attachments.map((a) => `\`${a.name}\` (${a.kind})`).join(', ')}`,
        ''
      );
    }
    if (msg.references.length > 0) {
      out.push(
        `**References:** ${msg.references.map((r) => `[${r.kind}: ${r.label}]`).join(', ')}`,
        ''
      );
    }

    out.push(msg.content, '');

    const payloadLines = summarizePayloadLines(msg.payload ?? {});
    if (payloadLines.length > 0) {
      out.push('**Structured Output:**', ...payloadLines.map((l) => `> ${l}`), '');
    }
    out.push('---', '');
  }

  return out.join('\n');
}

export async function exportChatToPdf(
  chat: BrokerChat,
  messages: BrokerChatMessage[],
  actorLabel: string
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: {
        Title: chat.title,
        Author: `BrokerForge (${actorLabel})`,
        Subject: 'BrokerForge AI Broker Conversation Transcript',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).font('Helvetica-Bold').fillColor('#111827').text(chat.title);
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .font('Helvetica')
      .fillColor('#6B7280')
      .text(
        `BrokerForge AI Broker Transcript  |  Actor: ${actorLabel}  |  Messages: ${messages.length}  |  Exported: ${new Date().toISOString()}`
      );
    doc.moveDown(0.8);
    doc
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.width - doc.page.margins.right, doc.y)
      .strokeColor('#E5E7EB')
      .stroke();
    doc.moveDown(0.8);

    for (const msg of messages) {
      const roleTitle =
        msg.role === 'user'
          ? `USER${msg.editedAt ? ' (edited)' : ''}`
          : `AI BROKER${msg.providerUsed ? ` · ${msg.providerUsed}` : ''}`;

      doc
        .fontSize(9.5)
        .font('Helvetica-Bold')
        .fillColor(msg.role === 'user' ? '#1D4ED8' : '#059669')
        .text(`${roleTitle}  ·  ${new Date(msg.createdAt).toLocaleString()}`);

      if (msg.attachments.length > 0) {
        doc
          .fontSize(8.5)
          .font('Helvetica-Oblique')
          .fillColor('#4B5563')
          .text(`Attachments: ${msg.attachments.map((a) => `${a.name} (${a.kind})`).join(', ')}`);
      }
      if (msg.references.length > 0) {
        doc
          .fontSize(8.5)
          .font('Helvetica-Oblique')
          .fillColor('#4B5563')
          .text(`References: ${msg.references.map((r) => `[${r.kind}] ${r.label}`).join(', ')}`);
      }

      doc.moveDown(0.2);
      doc.fontSize(10.5).font('Helvetica').fillColor('#111827').text(msg.content, {
        lineGap: 3,
      });

      const payloadLines = summarizePayloadLines(msg.payload ?? {});
      if (payloadLines.length > 0) {
        doc.moveDown(0.3);
        doc
          .fontSize(9)
          .font('Helvetica')
          .fillColor('#374151')
          .text(payloadLines.join('\n'), {
            indent: 12,
            lineGap: 2,
          });
      }

      doc.moveDown(0.7);
      doc
        .moveTo(doc.page.margins.left, doc.y)
        .lineTo(doc.page.width - doc.page.margins.right, doc.y)
        .strokeColor('#F3F4F6')
        .stroke();
      doc.moveDown(0.6);
    }

    doc.end();
  });
}

export async function exportChatToDocx(
  chat: BrokerChat,
  messages: BrokerChatMessage[],
  actorLabel: string
): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      text: chat.title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `BrokerForge AI Broker Transcript  •  Actor: ${actorLabel}  •  Messages: ${messages.length}  •  Updated: ${new Date(chat.updatedAt).toLocaleString()}`,
          size: 18,
          color: '6B7280',
        }),
      ],
      spacing: { after: 280 },
    }),
  ];

  for (const msg of messages) {
    const roleLabel =
      msg.role === 'user'
        ? `User${msg.editedAt ? ' (edited)' : ''}`
        : `AI Broker${msg.providerUsed ? ` (${msg.providerUsed})` : ''}`;

    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        spacing: { before: 160, after: 80 },
        children: [
          new TextRun({
            text: `${roleLabel} — ${new Date(msg.createdAt).toLocaleString()}`,
            bold: true,
            color: msg.role === 'user' ? '1D4ED8' : '047857',
          }),
        ],
      })
    );

    if (msg.attachments.length > 0 || msg.references.length > 0) {
      const metaParts: string[] = [];
      if (msg.attachments.length > 0) {
        metaParts.push(`Attachments: ${msg.attachments.map((a) => `${a.name} (${a.kind})`).join(', ')}`);
      }
      if (msg.references.length > 0) {
        metaParts.push(`References: ${msg.references.map((r) => `[${r.kind}] ${r.label}`).join(', ')}`);
      }
      children.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [
            new TextRun({
              text: metaParts.join('  |  '),
              italics: true,
              size: 18,
              color: '4B5563',
            }),
          ],
        })
      );
    }

    for (const para of msg.content.split(/\n{2,}/)) {
      children.push(
        new Paragraph({
          text: para.trim(),
          spacing: { after: 120 },
        })
      );
    }

    const teasers = Array.isArray((msg.payload as Record<string, unknown>)?.teasers)
      ? ((msg.payload as Record<string, unknown>).teasers as Array<Record<string, unknown>>)
      : [];
    if (teasers.length > 0) {
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
            left: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
            right: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'E5E7EB' },
            insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'E5E7EB' },
          },
          rows: [
            new TableRow({
              children: [
                new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Domain', bold: true, size: 18 })] })] }),
                new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Fit', bold: true, size: 18 })] })] }),
                new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Blind Teaser', bold: true, size: 18 })] })] }),
                new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Pricing', bold: true, size: 18 })] })] }),
              ],
            }),
            ...teasers.map(
              (t) =>
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph({ text: String(t.domain ?? '').toUpperCase() })] }),
                    new TableCell({ children: [new Paragraph({ text: `${Number(t.fitScore ?? 0).toFixed(0)}%` })] }),
                    new TableCell({ children: [new Paragraph({ text: String(t.redactedTeaser ?? '') })] }),
                    new TableCell({
                      children: [
                        new Paragraph({
                          text: `${Number(t.unlockCostCredits ?? 0)} Cr / $${Number(t.estimatedRawPriceUsd ?? 0)}`,
                        }),
                      ],
                    }),
                  ],
                })
            ),
          ],
        })
      );
    } else {
      const payloadLines = summarizePayloadLines(msg.payload ?? {});
      for (const line of payloadLines) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.LEFT,
            spacing: { after: 60 },
            children: [
              new TextRun({
                text: line,
                size: 19,
                color: '374151',
              }),
            ],
          })
        );
      }
    }
  }

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
