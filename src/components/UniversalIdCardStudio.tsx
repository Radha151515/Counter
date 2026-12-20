import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  ArrowDownToLine,
  Check,
  Crop,
  Eye,
  EyeOff,
  FileText,
  FlipHorizontal2,
  Image as ImageIcon,
  Layers,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  autoCropPortraitDataUrl,
  createDefaultElements,
  generateBatchPdfBytes,
  generateBatchZipBytes,
  generateBothJpgZipBytes,
  generateEpsonTrayCardPdfBytes,
  generateSingleCardPdfBytes,
  getCardDimensions,
  getTemplateById,
  ID_CARD_TEMPLATES,
  IdCardBatchRecord,
  IdCardCategory,
  IdCardDataFields,
  IdCardDesignStyle,
  IdCardElementKey,
  IdCardElementLayout,
  IdCardFontFamily,
  IdCardMediaAssets,
  IdCardOrientation,
  IdCardSide,
  isRestrictedCategory,
  parseBatchCsvText,
  renderCardSideToCanvas,
  renderSideJpgBytes,
  sanitizeFilename,
  triggerBlobDownload,
} from '../lib/idCardEngine';
import type { ActiveCustomerOrderSession, IdCardSavedRecord } from '../types';
import { FarmerIdPdfExtractor } from './FarmerIdPdfExtractor';

interface UniversalIdCardStudioProps {
  isAdmin?: boolean;
  adminToken?: string;
  epsonPrinterName?: string;
  brotherPrinterName?: string;
  agentOnline?: boolean;
  epsonOnline?: boolean;
  brotherOnline?: boolean;
  trayVerified?: boolean;
  pricePerSheetPaise?: number;
  customerMenuEnabled?: boolean;
  onCustomerMenuToggle?: (enabled: boolean) => void;
  onOrderCreated?: (session: ActiveCustomerOrderSession) => void;
  onRefreshDashboard?: () => void;
}

type LeftPanelTab = 'DETAILS' | 'MEDIA' | 'DESIGN' | 'LAYERS' | 'BATCH';
type StudioMode = 'DESIGNER' | 'FARMER_PDF';

const INITIAL_TEMPLATE = getTemplateById('CSC_VLE');

const DEFAULT_MEDIA: IdCardMediaAssets = {
  photoDataUrl: null,
  photoZoom: 1,
  photoOffsetX: 0,
  photoOffsetY: 0,
  logoDataUrl: null,
  signatureDataUrl: null,
  stampDataUrl: null,
  frontBackgroundDataUrl: null,
  backBackgroundDataUrl: null,
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

function isValidImageFile(file: File): boolean {
  const name = file.name.toLowerCase();
  const extOk = name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.png') || name.endsWith('.webp');
  const mimeOk = file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp' || !file.type;
  return extOk && mimeOk && file.size <= 10 * 1024 * 1024;
}

export const UniversalIdCardStudio: React.FC<UniversalIdCardStudioProps> = ({
  isAdmin = false,
  adminToken = '',
  epsonPrinterName = 'EPSON L8050 Series',
  brotherPrinterName = 'Brother DCP-B7640DWB',
  agentOnline = false,
  epsonOnline = false,
  brotherOnline = false,
  trayVerified = false,
  pricePerSheetPaise = 1000,
  customerMenuEnabled = false,
  onCustomerMenuToggle,
  onOrderCreated,
  onRefreshDashboard,
}) => {
  const [studioMode, setStudioMode] = useState<StudioMode>('DESIGNER');
  const [category, setCategory] = useState<IdCardCategory>(INITIAL_TEMPLATE.id);
  const [orientation, setOrientation] = useState<IdCardOrientation>(INITIAL_TEMPLATE.defaultOrientation);
  const [activeSide, setActiveSide] = useState<IdCardSide>('FRONT');
  const [leftTab, setLeftTab] = useState<LeftPanelTab>('DETAILS');
  const [fields, setFields] = useState<IdCardDataFields>({ ...INITIAL_TEMPLATE.defaultFields });
  const [style, setStyle] = useState<IdCardDesignStyle>({
    ...INITIAL_TEMPLATE.defaultStyle,
    authAttested: false,
  });
  const [media, setMedia] = useState<IdCardMediaAssets>({ ...DEFAULT_MEDIA });
  const [elements, setElements] = useState<IdCardElementLayout[]>(() =>
    createDefaultElements(
      INITIAL_TEMPLATE.defaultOrientation,
      INITIAL_TEMPLATE.defaultStyle.accentColor,
      INITIAL_TEMPLATE.defaultStyle.headerTextColor,
    ),
  );
  const [selectedKey, setSelectedKey] = useState<IdCardElementKey | null>('holderName');
  const [showGuides, setShowGuides] = useState(true);
  const [zoom, setZoom] = useState(1);

  // Batch queue for multiple ID card generation
  const [batchRecords, setBatchRecords] = useState<IdCardBatchRecord[]>([]);
  const [csvDraft, setCsvDraft] = useState('');
  const [batchPdfMode, setBatchPdfMode] = useState<'CR80_PAGES' | 'A4_SHEET'>('A4_SHEET');

  // Saved private records (session token held strictly in React memory for customers)
  const [customerSessionToken, setCustomerSessionToken] = useState('');
  const [savedRecords, setSavedRecords] = useState<IdCardSavedRecord[]>([]);
  const [customerAccessFlag, setCustomerAccessFlag] = useState(customerMenuEnabled);
  const [togglingAccess, setTogglingAccess] = useState(false);

  // Print preview & Epson L8050 dispatch modal
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);
  const [frontPreviewUrl, setFrontPreviewUrl] = useState('');
  const [backPreviewUrl, setBackPreviewUrl] = useState('');
  const [traySafetyChecked, setTraySafetyChecked] = useState(trayVerified);
  const [manualFlipConfirmed, setManualFlipConfirmed] = useState(false);
  const [frontDispatchedJobCode, setFrontDispatchedJobCode] = useState('');
  const [printQuality, setPrintQuality] = useState<'STANDARD' | 'HIGH' | 'BEST_PHOTO'>('HIGH');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI_QR' | 'UNPAID'>('CASH');

  // Status / busy states
  const [busyLabel, setBusyLabel] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Canvas & drag refs
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const frontThumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backThumbCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const dragStateRef = useRef<{
    mode: 'MOVE' | 'RESIZE';
    key: IdCardElementKey;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    rectW: number;
    rectH: number;
  } | null>(null);

  const activeTemplate = useMemo(() => getTemplateById(category), [category]);
  const dims = useMemo(() => getCardDimensions(orientation), [orientation]);
  const restricted = isRestrictedCategory(category);

  useEffect(() => {
    setCustomerAccessFlag(customerMenuEnabled);
  }, [customerMenuEnabled]);

  useEffect(() => {
    setTraySafetyChecked(trayVerified);
  }, [trayVerified]);

  // Fetch privately saved cards (Admin or isolated customer token)
  const refreshSavedRecords = useCallback(async (overrideToken?: string) => {
    try {
      if (isAdmin && adminToken) {
        const res = await apiRequest<{
          id_card_customer_enabled: boolean;
          records: IdCardSavedRecord[];
        }>('/api/admin/id-cards', { method: 'GET' }, { adminToken });
        setSavedRecords(res.records);
        setCustomerAccessFlag(res.id_card_customer_enabled);
      } else {
        const tok = overrideToken || customerSessionToken;
        if (!tok) return;
        const res = await apiRequest<{ records: IdCardSavedRecord[] }>(
          '/api/id-cards/mine',
          { method: 'GET', headers: { 'x-idcard-token': tok } },
        );
        setSavedRecords(res.records);
      }
    } catch {
      // Quiet fail on background refresh
    }
  }, [isAdmin, adminToken, customerSessionToken]);

  useEffect(() => {
    if (isAdmin && adminToken) {
      void refreshSavedRecords();
    }
  }, [isAdmin, adminToken, refreshSavedRecords]);

  // Render active main canvas whenever state changes
  useEffect(() => {
    let cancelled = false;
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    void renderCardSideToCanvas(canvas, {
      side: activeSide,
      orientation,
      fields,
      media,
      style,
      elements,
      showGuides,
      selectedKey,
    }).catch(() => {
      if (!cancelled) setErrorMsg('Preview render encountered an error');
    });
    return () => {
      cancelled = true;
    };
  }, [activeSide, orientation, fields, media, style, elements, showGuides, selectedKey]);

  // Render side-by-side thumbnails (Front & Back)
  useEffect(() => {
    const fCanvas = frontThumbCanvasRef.current;
    const bCanvas = backThumbCanvasRef.current;
    if (fCanvas) {
      void renderCardSideToCanvas(fCanvas, {
        side: 'FRONT',
        orientation,
        fields,
        media,
        style,
        elements,
        showGuides: false,
        selectedKey: null,
      });
    }
    if (bCanvas) {
      void renderCardSideToCanvas(bCanvas, {
        side: 'BACK',
        orientation,
        fields,
        media,
        style,
        elements,
        showGuides: false,
        selectedKey: null,
      });
    }
  }, [orientation, fields, media, style, elements]);

  const handleApplyTemplate = (nextCategory: IdCardCategory) => {
    const tpl = getTemplateById(nextCategory);
    setCategory(tpl.id);
    setOrientation(tpl.defaultOrientation);
    setFields({ ...tpl.defaultFields });
    setStyle({
      ...tpl.defaultStyle,
      authAttested: false,
      isSample: tpl.restricted ? true : tpl.defaultStyle.isSample,
    });
    setElements(createDefaultElements(tpl.defaultOrientation, tpl.defaultStyle.accentColor, tpl.defaultStyle.headerTextColor));
    setSelectedKey('holderName');
    setActiveSide('FRONT');
    setFrontDispatchedJobCode('');
    setManualFlipConfirmed(false);
    setStatusMsg(`Loaded template: ${tpl.name}`);
    setErrorMsg('');
  };

  const handleOrientationChange = (next: IdCardOrientation) => {
    if (next === orientation) return;
    setOrientation(next);
    setElements(createDefaultElements(next, style.accentColor, style.headerTextColor));
    setFrontDispatchedJobCode('');
    setManualFlipConfirmed(false);
  };

  const handleResetLayout = () => {
    setElements(createDefaultElements(orientation, style.accentColor, style.headerTextColor));
    setStatusMsg('Layout positions reset to default CR80 safe margins.');
  };

  const updateSelectedElement = (patch: Partial<IdCardElementLayout>) => {
    if (!selectedKey) return;
    setElements((prev) =>
      prev.map((el) => (el.key === selectedKey && el.side === activeSide ? { ...el, ...patch } : el)),
    );
  };

  const selectedElement = useMemo(
    () => elements.find((e) => e.key === selectedKey && e.side === activeSide) || null,
    [elements, selectedKey, activeSide],
  );

  // Interactive pointer drag & resize inside the main card canvas
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const wrapper = stageWrapperRef.current;
    if (!wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;

    const sideEls = elements.filter((el) => el.side === activeSide && el.visible);
    // Check resize corner of currently selected element first
    if (selectedElement) {
      const rx = selectedElement.x + selectedElement.w;
      const ry = selectedElement.y + selectedElement.h;
      if (Math.abs(nx - rx) <= 0.032 && Math.abs(ny - ry) <= 0.042) {
        dragStateRef.current = {
          mode: 'RESIZE',
          key: selectedElement.key,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: selectedElement.x,
          origY: selectedElement.y,
          origW: selectedElement.w,
          origH: selectedElement.h,
          rectW: rect.width,
          rectH: rect.height,
        };
        wrapper.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Otherwise hit-test topmost matching element
    for (let i = sideEls.length - 1; i >= 0; i--) {
      const el = sideEls[i];
      if (nx >= el.x && nx <= el.x + el.w && ny >= el.y && ny <= el.y + el.h) {
        setSelectedKey(el.key);
        dragStateRef.current = {
          mode: 'MOVE',
          key: el.key,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: el.x,
          origY: el.y,
          origW: el.w,
          origH: el.h,
          rectW: rect.width,
          rectH: rect.height,
        };
        wrapper.setPointerCapture(e.pointerId);
        return;
      }
    }
    setSelectedKey(null);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds) return;
    const dx = (e.clientX - ds.startClientX) / ds.rectW;
    const dy = (e.clientY - ds.startClientY) / ds.rectH;

    setElements((prev) =>
      prev.map((el) => {
        if (el.key !== ds.key || el.side !== activeSide) return el;
        if (ds.mode === 'MOVE') {
          let nextX = Math.max(0, Math.min(1 - el.w, ds.origX + dx));
          let nextY = Math.max(0, Math.min(1 - el.h, ds.origY + dy));
          // Gentle center snap
          if (Math.abs(nextX + el.w / 2 - 0.5) < 0.012) nextX = 0.5 - el.w / 2;
          if (Math.abs(nextY + el.h / 2 - 0.5) < 0.012) nextY = 0.5 - el.h / 2;
          return { ...el, x: Number(nextX.toFixed(4)), y: Number(nextY.toFixed(4)) };
        }
        const nextW = Math.max(0.06, Math.min(1 - el.x, ds.origW + dx));
        const nextH = Math.max(0.03, Math.min(1 - el.y, ds.origH + dy));
        return { ...el, w: Number(nextW.toFixed(4)), h: Number(nextH.toFixed(4)) };
      }),
    );
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current && stageWrapperRef.current) {
      try {
        stageWrapperRef.current.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    dragStateRef.current = null;
  };

  const handleMediaUpload = async (
    target: 'photo' | 'logo' | 'signature' | 'stamp' | 'frontBg' | 'backBg',
    file: File | undefined,
  ) => {
    if (!file) return;
    if (!isValidImageFile(file)) {
      setErrorMsg('Please select a JPG, PNG, or WebP image under 10 MB.');
      return;
    }
    setErrorMsg('');
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (target === 'photo') {
        const cropped = await autoCropPortraitDataUrl(dataUrl, orientation === 'PORTRAIT' ? 0.78 : 0.8);
        setMedia((prev) => ({ ...prev, photoDataUrl: cropped, photoZoom: 1, photoOffsetX: 0, photoOffsetY: 0 }));
        setStatusMsg('Portrait photo uploaded & auto-cropped with full head and shoulders preserved.');
      } else if (target === 'logo') {
        setMedia((prev) => ({ ...prev, logoDataUrl: dataUrl }));
        setStatusMsg('Authorized organization logo applied.');
      } else if (target === 'signature') {
        setMedia((prev) => ({ ...prev, signatureDataUrl: dataUrl }));
        setStatusMsg('Signature image applied.');
      } else if (target === 'stamp') {
        setMedia((prev) => ({ ...prev, stampDataUrl: dataUrl }));
        setStatusMsg('Authorized stamp image applied.');
      } else if (target === 'frontBg') {
        setMedia((prev) => ({ ...prev, frontBackgroundDataUrl: dataUrl }));
        setStatusMsg('Official Front background artwork applied.');
      } else if (target === 'backBg') {
        setMedia((prev) => ({ ...prev, backBackgroundDataUrl: dataUrl }));
        setStatusMsg('Official Back background artwork applied.');
      }
    } catch {
      setErrorMsg('Could not process the selected image file.');
    }
  };

  const handleAutoCropExistingPhoto = async () => {
    if (!media.photoDataUrl) return;
    try {
      const cropped = await autoCropPortraitDataUrl(media.photoDataUrl, orientation === 'PORTRAIT' ? 0.78 : 0.8);
      setMedia((prev) => ({ ...prev, photoDataUrl: cropped, photoZoom: 1, photoOffsetX: 0, photoOffsetY: 0 }));
      setStatusMsg('Portrait re-framed with safe headroom and shoulders.');
    } catch {
      setErrorMsg('Portrait auto-crop failed.');
    }
  };

  const renderPairBytes = useCallback(async (override?: Partial<IdCardDataFields>, photoOverride?: string | null) => {
    const mergedFields = override ? { ...fields, ...override } : fields;
    const mergedMedia = photoOverride !== undefined ? { ...media, photoDataUrl: photoOverride } : media;
    const [frontJpg, backJpg] = await Promise.all([
      renderSideJpgBytes({ side: 'FRONT', orientation, fields: mergedFields, media: mergedMedia, style, elements }),
      renderSideJpgBytes({ side: 'BACK', orientation, fields: mergedFields, media: mergedMedia, style, elements }),
    ]);
    return { frontJpg, backJpg };
  }, [fields, media, orientation, style, elements]);

  const baseName = useMemo(
    () => `${category.toLowerCase()}_${sanitizeFilename(fields.holderName || 'card')}`,
    [category, fields.holderName],
  );

  // Single-card downloads
  const handleDownloadFrontJpg = async () => {
    setBusyLabel('Rendering Front JPG (300 DPI)...');
    setErrorMsg('');
    try {
      const bytes = await renderSideJpgBytes({ side: 'FRONT', orientation, fields, media, style, elements });
      triggerBlobDownload(bytes, 'image/jpeg', `${baseName}_FRONT_300DPI.jpg`);
      setStatusMsg(`Front JPG downloaded (${dims.widthPx}×${dims.heightPx} px · 300 DPI).`);
    } catch {
      setErrorMsg('Failed to export Front JPG.');
    } finally {
      setBusyLabel('');
    }
  };

  const handleDownloadBackJpg = async () => {
    setBusyLabel('Rendering Back JPG (300 DPI)...');
    setErrorMsg('');
    try {
      const bytes = await renderSideJpgBytes({ side: 'BACK', orientation, fields, media, style, elements });
      triggerBlobDownload(bytes, 'image/jpeg', `${baseName}_BACK_300DPI.jpg`);
      setStatusMsg(`Back JPG downloaded (${dims.widthPx}×${dims.heightPx} px · 300 DPI).`);
    } catch {
      setErrorMsg('Failed to export Back JPG.');
    } finally {
      setBusyLabel('');
    }
  };

  const handleDownloadBothJpg = async () => {
    setBusyLabel('Packaging Front & Back JPG (ZIP)...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await renderPairBytes();
      const zip = await generateBothJpgZipBytes(frontJpg, backJpg, baseName);
      triggerBlobDownload(zip, 'application/zip', `${baseName}_FRONT_BACK_300DPI.zip`);
      setStatusMsg('Both Front & Back 300 DPI JPGs downloaded in ZIP.');
    } catch {
      setErrorMsg('Failed to package Both JPG ZIP.');
    } finally {
      setBusyLabel('');
    }
  };

  const handleDownloadPdf = async () => {
    setBusyLabel('Generating Print-Ready CR80 PDF...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await renderPairBytes();
      const pdfBytes = await generateSingleCardPdfBytes(frontJpg, backJpg, orientation);
      triggerBlobDownload(pdfBytes, 'application/pdf', `${baseName}_CR80_${dims.widthMm}x${dims.heightMm}mm.pdf`);
      setStatusMsg(`Print-Ready CR80 PDF downloaded (${dims.widthMm}×${dims.heightMm} mm, 2 pages: Front & Back).`);
    } catch {
      setErrorMsg('Failed to generate Print-Ready PDF.');
    } finally {
      setBusyLabel('');
    }
  };

  // Batch queue actions
  const handleAddCurrentToBatch = () => {
    const rec: IdCardBatchRecord = {
      id: `rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      holderName: fields.holderName,
      fatherName: fields.fatherName,
      dob: fields.dob,
      designation: fields.designation,
      idNumber: fields.idNumber,
      mobile: fields.mobile,
      validity: fields.validity,
      address: fields.address,
      qrPayload: fields.qrPayload,
      barcodeValue: fields.barcodeValue,
      photoDataUrl: media.photoDataUrl,
    };
    setBatchRecords((prev) => [...prev, rec]);
    setStatusMsg(`Added "${rec.holderName || 'Untitled'}" to batch (${batchRecords.length + 1} cards).`);
  };

  const handleImportCsv = () => {
    const parsed = parseBatchCsvText(csvDraft);
    if (parsed.length === 0) {
      setErrorMsg('Paste CSV rows as: Name,FatherName,DOB,Designation,IDNumber,Mobile,Validity,Address,QRData');
      return;
    }
    setBatchRecords((prev) => [...prev, ...parsed]);
    setCsvDraft('');
    setErrorMsg('');
    setStatusMsg(`Imported ${parsed.length} records into batch queue.`);
  };

  const handleDownloadBatchZip = async () => {
    if (batchRecords.length === 0) return;
    setBusyLabel(`Generating ${batchRecords.length} cards (ZIP)...`);
    setErrorMsg('');
    try {
      const rendered: Array<{ label: string; frontJpg: Uint8Array; backJpg: Uint8Array }> = [];
      for (const rec of batchRecords) {
        const pair = await renderPairBytes(
          {
            holderName: rec.holderName,
            fatherName: rec.fatherName,
            dob: rec.dob,
            designation: rec.designation,
            idNumber: rec.idNumber,
            mobile: rec.mobile,
            validity: rec.validity,
            address: rec.address,
            qrPayload: rec.qrPayload || `${rec.holderName} | ${rec.idNumber}`,
            barcodeValue: rec.barcodeValue || rec.idNumber,
          },
          rec.photoDataUrl,
        );
        rendered.push({ label: rec.holderName || rec.idNumber, ...pair });
      }
      const zip = await generateBatchZipBytes(rendered);
      triggerBlobDownload(zip, 'application/zip', `${category.toLowerCase()}_BATCH_${rendered.length}_CARDS.zip`);
      setStatusMsg(`Downloaded ${rendered.length} cards (${rendered.length * 2} JPG files) in ZIP.`);
    } catch {
      setErrorMsg('Batch ZIP export failed.');
    } finally {
      setBusyLabel('');
    }
  };

  const handleDownloadBatchPdf = async () => {
    if (batchRecords.length === 0) return;
    setBusyLabel(`Generating ${batchRecords.length}-card Batch PDF...`);
    setErrorMsg('');
    try {
      const rendered: Array<{ frontJpg: Uint8Array; backJpg: Uint8Array }> = [];
      for (const rec of batchRecords) {
        const pair = await renderPairBytes(
          {
            holderName: rec.holderName,
            fatherName: rec.fatherName,
            dob: rec.dob,
            designation: rec.designation,
            idNumber: rec.idNumber,
            mobile: rec.mobile,
            validity: rec.validity,
            address: rec.address,
            qrPayload: rec.qrPayload || `${rec.holderName} | ${rec.idNumber}`,
            barcodeValue: rec.barcodeValue || rec.idNumber,
          },
          rec.photoDataUrl,
        );
        rendered.push(pair);
      }
      const pdfBytes = await generateBatchPdfBytes(rendered, orientation, batchPdfMode);
      triggerBlobDownload(
        pdfBytes,
        'application/pdf',
        `${category.toLowerCase()}_BATCH_${rendered.length}_${batchPdfMode}.pdf`,
      );
      setStatusMsg(`Batch PDF (${batchPdfMode === 'A4_SHEET' ? 'A4 Cut-Sheet' : 'CR80 Pages'}) downloaded for ${rendered.length} cards.`);
    } catch {
      setErrorMsg('Batch PDF export failed.');
    } finally {
      setBusyLabel('');
    }
  };

  // Save privately to server (strictly isolated per Admin or customer token)
  const handleSavePrivately = async () => {
    if (restricted && !style.isSample && !style.authAttested) {
      setErrorMsg('Confirm the authorization attestation checkbox before saving a non-SAMPLE restricted ID card.');
      return;
    }
    setBusyLabel('Saving privately...');
    setErrorMsg('');
    try {
      const { frontJpg, backJpg } = await renderPairBytes();
      const pdfBytes = await generateSingleCardPdfBytes(frontJpg, backJpg, orientation);

      const form = new FormData();
      form.append('category', category);
      form.append('orientation', orientation);
      form.append('is_sample', String(style.isSample));
      form.append('auth_attested', String(style.authAttested));
      form.append('holder_label', fields.holderName.slice(0, 80));
      form.append('organization_label', fields.organizationName.slice(0, 100));
      form.append('card_number', fields.idNumber.slice(0, 40));
      form.append('front_jpg', new Blob([frontJpg as BlobPart], { type: 'image/jpeg' }), 'front.jpg');
      form.append('back_jpg', new Blob([backJpg as BlobPart], { type: 'image/jpeg' }), 'back.jpg');
      form.append('card_pdf', new Blob([pdfBytes as BlobPart], { type: 'application/pdf' }), 'card.pdf');

      const extraHeaders: Record<string, string> = {};
      if (!isAdmin && customerSessionToken) {
        extraHeaders['x-idcard-token'] = customerSessionToken;
      }

      const res = await apiRequest<{ record: IdCardSavedRecord; customer_token?: string }>(
        '/api/id-cards/save',
        { method: 'POST', body: form, headers: extraHeaders },
        isAdmin && adminToken ? { adminToken } : undefined,
      );

      const nextToken = res.customer_token || customerSessionToken;
      if (res.customer_token) {
        setCustomerSessionToken(res.customer_token);
      }
      setStatusMsg(`Saved privately as ${res.record.card_code}. Only your session${isAdmin ? ' / Admin' : ''} can access these files.`);
      await refreshSavedRecords(nextToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save ID card privately.');
    } finally {
      setBusyLabel('');
    }
  };

  const handleDownloadSavedFile = async (cardCode: string, kind: 'front' | 'back' | 'pdf') => {
    setErrorMsg('');
    try {
      const headers: Record<string, string> = {};
      if (isAdmin && adminToken) headers.Authorization = `Bearer ${adminToken}`;
      else if (customerSessionToken) headers['x-idcard-token'] = customerSessionToken;

      const resp = await fetch(`/api/id-cards/${encodeURIComponent(cardCode)}/file/${kind}`, { headers });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${resp.status}`);
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const mime = kind === 'pdf' ? 'application/pdf' : 'image/jpeg';
      const ext = kind === 'pdf' ? 'pdf' : 'jpg';
      triggerBlobDownload(bytes, mime, `${cardCode}_${kind}.${ext}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to download private file.');
    }
  };

  const handleDeleteSavedRecord = async (id: number) => {
    if (!isAdmin || !adminToken) return;
    setErrorMsg('');
    try {
      await apiRequest(`/api/admin/id-cards/${id}`, { method: 'DELETE' }, { adminToken });
      setSavedRecords((prev) => prev.filter((r) => r.id !== id));
      setStatusMsg('Deleted saved card and private files.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleToggleCustomerAccess = async () => {
    if (!isAdmin || !adminToken) return;
    setTogglingAccess(true);
    setErrorMsg('');
    try {
      const next = !customerAccessFlag;
      const res = await apiRequest<{ ok: boolean; id_card_customer_enabled: boolean }>(
        '/api/admin/id-card-settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id_card_customer_enabled: next }),
        },
        { adminToken },
      );
      setCustomerAccessFlag(res.id_card_customer_enabled);
      onCustomerMenuToggle?.(res.id_card_customer_enabled);
      onRefreshDashboard?.();
      setStatusMsg(
        res.id_card_customer_enabled
          ? 'Universal ID Card Maker is now enabled in the Customer / Service menu.'
          : 'Universal ID Card Maker is now Admin-only (hidden from Customer menu).',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update customer access.');
    } finally {
      setTogglingAccess(false);
    }
  };

  // Open Epson L8050 Print Preview modal with exact rendered Front & Back snapshots
  const handleOpenPrintPreview = async () => {
    setBusyLabel('Preparing Epson L8050 Print Preview...');
    setErrorMsg('');
    try {
      const fCanvas = document.createElement('canvas');
      const bCanvas = document.createElement('canvas');
      await Promise.all([
        renderCardSideToCanvas(fCanvas, { side: 'FRONT', orientation, fields, media, style, elements, showGuides: false, selectedKey: null }),
        renderCardSideToCanvas(bCanvas, { side: 'BACK', orientation, fields, media, style, elements, showGuides: false, selectedKey: null }),
      ]);
      setFrontPreviewUrl(fCanvas.toDataURL('image/jpeg', 0.94));
      setBackPreviewUrl(bCanvas.toDataURL('image/jpeg', 0.94));
      setPrintPreviewOpen(true);
    } catch {
      setErrorMsg('Failed to prepare print preview.');
    } finally {
      setBusyLabel('');
    }
  };

  // Dispatch Front or Back side to existing Epson L8050 PVC Print Queue (/api/admin/pvc-print/dispatch)
  const handleDispatchEpsonSide = async (side: 'FRONT' | 'BACK') => {
    if (!isAdmin || !adminToken) return;
    if (restricted && !style.isSample && !style.authAttested) {
      setErrorMsg('Confirm the authorization attestation checkbox before printing a non-SAMPLE restricted card.');
      return;
    }
    if (!traySafetyChecked) {
      setErrorMsg('Confirm that the Epson L8050 ID Card Tray & coated PVC card (0.76 mm) are loaded properly.');
      return;
    }
    if (side === 'BACK' && !manualFlipConfirmed) {
      setErrorMsg('Please flip the printed PVC card manually and tick the flip confirmation box before printing the Back side.');
      return;
    }

    setBusyLabel(`Queueing ${side} side for Epson L8050...`);
    setErrorMsg('');
    try {
      const sideJpg = await renderSideJpgBytes({ side, orientation, fields, media, style, elements });
      const trayPdf = await generateEpsonTrayCardPdfBytes(sideJpg, orientation);

      const form = new FormData();
      form.append('card_pdf', new Blob([trayPdf as BlobPart], { type: 'application/pdf' }), `idcard_${side.toLowerCase()}.pdf`);
      form.append('side', side);
      form.append('doc_type', `ID_CARD_${category}`);
      form.append('printer_name', epsonPrinterName);
      form.append('print_quality', printQuality);
      form.append('payment_mode', paymentMode);
      form.append('tray_safety_confirmed', 'true');
      form.append('two_pass_mode', side === 'BACK' ? 'true' : 'false');
      form.append('manual_flip_confirmed', side === 'BACK' && manualFlipConfirmed ? 'true' : 'false');
      form.append('idempotency_key', `idc-${category}-${side}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

      const res = await apiRequest<{ job: { job_code: string; assigned_printer: string } }>(
        '/api/admin/pvc-print/dispatch',
        { method: 'POST', body: form },
        { adminToken },
      );

      if (side === 'FRONT') {
        setFrontDispatchedJobCode(res.job.job_code);
        setManualFlipConfirmed(false);
        setStatusMsg(
          `Front side queued (${res.job.job_code}) to ${res.job.assigned_printer}. Wait for printing to finish, manually flip the PVC card face-up in the tray, then print Back side.`,
        );
      } else {
        setStatusMsg(`Back side queued (${res.job.job_code}) to ${res.job.assigned_printer}.`);
      }
      onRefreshDashboard?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to queue ${side} side for Epson L8050.`);
    } finally {
      setBusyLabel('');
    }
  };

  const handleToggleSample = (nextSample: boolean) => {
    if (!nextSample && restricted && !style.authAttested) {
      setErrorMsg('Tick the Authorization Attestation box below to confirm you have permission before removing the SAMPLE watermark.');
      return;
    }
    setErrorMsg('');
    setStyle((prev) => ({ ...prev, isSample: nextSample }));
  };

  const aspectRatioCss = orientation === 'LANDSCAPE' ? '86 / 54' : '54 / 86';
  const stageMaxWidth = orientation === 'LANDSCAPE' ? Math.round(640 * zoom) : Math.round(390 * zoom);

  if (studioMode === 'FARMER_PDF') {
    return (
      <div className="space-y-3">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pt-4">
          <div className="inline-flex p-1 bg-slate-200/70 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setStudioMode('DESIGNER')}
              className="px-3.5 py-1.5 rounded-md text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
            >
              ID Card Designer (10 Templates)
            </button>
            <button
              type="button"
              onClick={() => setStudioMode('FARMER_PDF')}
              className="px-3.5 py-1.5 rounded-md bg-white text-royalblue shadow-xs cursor-pointer whitespace-nowrap"
            >
              Farmer ID PDF to Card
            </button>
          </div>
        </div>
        <FarmerIdPdfExtractor
          isAdmin={isAdmin}
          adminToken={adminToken}
          epsonPrinterName={epsonPrinterName}
          brotherPrinterName={brotherPrinterName}
          agentOnline={agentOnline}
          epsonOnline={epsonOnline}
          brotherOnline={brotherOnline}
          trayVerified={trayVerified}
          pricePerSheetPaise={pricePerSheetPaise}
          onOrderCreated={onOrderCreated}
          onRefreshDashboard={onRefreshDashboard}
        />
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-5 space-y-5">
      {/* Studio Mode Switch */}
      <div className="inline-flex p-1 bg-slate-200/70 rounded-lg text-xs font-semibold">
        <button
          type="button"
          onClick={() => setStudioMode('DESIGNER')}
          className="px-3.5 py-1.5 rounded-md bg-white text-royalblue shadow-xs cursor-pointer whitespace-nowrap"
        >
          ID Card Designer (10 Templates)
        </button>
        <button
          type="button"
          onClick={() => setStudioMode('FARMER_PDF')}
          className="px-3.5 py-1.5 rounded-md text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
        >
          Farmer ID PDF to Card
        </button>
      </div>

      {/* Studio Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-royalblue">
            Universal ID Card Generator Studio
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
            CR80 PVC Standard · {dims.widthMm} × {dims.heightMm} mm · {dims.widthPx} × {dims.heightPx} px · 300 DPI · Hindi &amp; English · Private Local Processing
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Admin-only toggle controlling whether customers see Universal ID Card Maker */}
          {isAdmin && (
            <button
              type="button"
              disabled={togglingAccess}
              onClick={handleToggleCustomerAccess}
              className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                customerAccessFlag
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
              title="Authorize or restrict customer/service menu access to Universal ID Card Maker"
            >
              <Users className="w-3.5 h-3.5" />
              {customerAccessFlag ? 'Customer Menu: Enabled' : 'Customer Menu: Admin Only'}
            </button>
          )}

          {/* Orientation Toggle */}
          <div className="inline-flex p-1 bg-slate-100 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => handleOrientationChange('LANDSCAPE')}
              className={`px-3 py-1.5 rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                orientation === 'LANDSCAPE' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Landscape 86×54
            </button>
            <button
              type="button"
              onClick={() => handleOrientationChange('PORTRAIT')}
              className={`px-3 py-1.5 rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                orientation === 'PORTRAIT' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Portrait 54×86
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleOpenPrintPreview()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-saffron hover:bg-saffron-dark rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Preview · Epson L8050
          </button>
        </div>
      </div>

      {/* Category / Template Strip (All 10 Templates) */}
      <div className="bg-white border border-slate-200 rounded-xl p-3">
        <div className="flex items-center justify-between gap-2 mb-2 px-1">
          <span className="text-xs font-semibold text-slate-700">
            Select Template ({ID_CARD_TEMPLATES.length} categories)
          </span>
          <span className="text-xs text-slate-500">
            {activeTemplate.hindiName}
          </span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {ID_CARD_TEMPLATES.map((tpl) => {
            const active = tpl.id === category;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => handleApplyTemplate(tpl.id)}
                className={`px-3 py-2 text-left rounded-lg border transition-colors shrink-0 cursor-pointer ${
                  active
                    ? 'bg-royalblue border-royalblue text-white'
                    : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-royalblue/50 hover:bg-white'
                }`}
              >
                <div className="text-xs font-semibold whitespace-nowrap">{tpl.name}</div>
                <div className={`text-[11px] whitespace-nowrap mt-0.5 ${active ? 'text-blue-100' : 'text-slate-500'}`}>
                  {tpl.restricted ? 'Authorized template · SAMPLE' : tpl.hindiName}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Authorization Notice for CSC / SBI BC / Govt / Farmer Templates */}
      {restricted && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                Authorized Content Required — {activeTemplate.name}
              </p>
              <p className="mt-0.5 text-amber-900/90">
                {activeTemplate.disclaimer}
              </p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 shrink-0 text-xs">
            <label className="inline-flex items-center gap-2 font-medium text-amber-950 cursor-pointer">
              <input
                type="checkbox"
                checked={style.authAttested}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setStyle((prev) => ({
                    ...prev,
                    authAttested: checked,
                    isSample: checked ? prev.isSample : true,
                  }));
                }}
                className="w-4 h-4 accent-royalblue"
              />
              I confirm authorized logo &amp; data permission
            </label>
            <button
              type="button"
              onClick={() => handleToggleSample(!style.isSample)}
              className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                style.isSample
                  ? 'bg-white border-amber-400 text-amber-950 hover:bg-amber-100'
                  : 'bg-emerald-600 border-emerald-700 text-white hover:bg-emerald-700'
              }`}
            >
              {style.isSample ? 'SAMPLE Watermark ON' : 'Authorized Output (No Watermark)'}
            </button>
          </div>
        </div>
      )}

      {/* Alerts */}
      {errorMsg && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}
      {statusMsg && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between gap-3">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}
      {busyLabel && (
        <div className="bg-blue-50 border border-blue-200 text-royalblue px-4 py-2.5 rounded-lg text-xs font-semibold">
          {busyLabel}
        </div>
      )}

      {/* Main 3-Column Studio Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT PANEL: Editor Controls */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Segmented Tabs */}
          <div className="grid grid-cols-5 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold">
            {([
              ['DETAILS', 'Details'],
              ['MEDIA', 'Media'],
              ['DESIGN', 'Design'],
              ['LAYERS', 'Layers'],
              ['BATCH', 'Batch'],
            ] as Array<[LeftPanelTab, string]>).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setLeftTab(id)}
                className={`py-2.5 text-center border-b-2 transition-colors cursor-pointer ${
                  leftTab === id
                    ? 'bg-white border-saffron text-royalblue font-bold'
                    : 'border-transparent text-slate-600 hover:text-royalblue'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-4 max-h-[680px] overflow-y-auto space-y-3.5 text-xs">
            {/* DETAILS TAB */}
            {leftTab === 'DETAILS' && (
              <>
                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Organization / Center Name</label>
                    <input
                      type="text"
                      value={fields.organizationName}
                      onChange={(e) => setFields((p) => ({ ...p, organizationName: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                      placeholder="English or हिंदी नाम"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Card Title / Subtitle</label>
                    <input
                      type="text"
                      value={fields.cardSubtitle}
                      onChange={(e) => setFields((p) => ({ ...p, cardSubtitle: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Full Name (नाम)</label>
                    <input
                      type="text"
                      value={fields.holderName}
                      onChange={(e) => setFields((p) => ({ ...p, holderName: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Father&apos;s / Guardian Name (पिता का नाम)</label>
                    <input
                      type="text"
                      value={fields.fatherName}
                      onChange={(e) => setFields((p) => ({ ...p, fatherName: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Designation / Class</label>
                      <input
                        type="text"
                        value={fields.designation}
                        onChange={(e) => setFields((p) => ({ ...p, designation: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">ID Number</label>
                      <input
                        type="text"
                        value={fields.idNumber}
                        onChange={(e) => setFields((p) => ({ ...p, idNumber: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-royalblue"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">DOB</label>
                      <input
                        type="text"
                        value={fields.dob}
                        onChange={(e) => setFields((p) => ({ ...p, dob: e.target.value }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-royalblue"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Mobile</label>
                      <input
                        type="text"
                        value={fields.mobile}
                        onChange={(e) => setFields((p) => ({ ...p, mobile: e.target.value }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-royalblue"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Validity</label>
                      <input
                        type="text"
                        value={fields.validity}
                        onChange={(e) => setFields((p) => ({ ...p, validity: e.target.value }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Address (पता)</label>
                    <textarea
                      rows={2}
                      value={fields.address}
                      onChange={(e) => setFields((p) => ({ ...p, address: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2 pt-2 border-t border-slate-100">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">QR Code Data</label>
                      <input
                        type="text"
                        value={fields.qrPayload}
                        onChange={(e) => setFields((p) => ({ ...p, qrPayload: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-royalblue"
                        placeholder="Text, ID, or verification URL"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Barcode Data (Code 128B)</label>
                      <input
                        type="text"
                        value={fields.barcodeValue}
                        onChange={(e) => setFields((p) => ({ ...p, barcodeValue: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-royalblue"
                        placeholder="ASCII ID number"
                      />
                    </div>
                  </div>
                  <div className="pt-2 border-t border-slate-100 space-y-2.5">
                    <p className="font-semibold text-royalblue">Back Side Content</p>
                    <input
                      type="text"
                      value={fields.backHeading}
                      onChange={(e) => setFields((p) => ({ ...p, backHeading: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                      placeholder="Back Heading"
                    />
                    <textarea
                      rows={3}
                      value={fields.backTerms}
                      onChange={(e) => setFields((p) => ({ ...p, backTerms: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                    />
                    <input
                      type="text"
                      value={fields.backContact}
                      onChange={(e) => setFields((p) => ({ ...p, backContact: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                      placeholder="Issuing Office Contact"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={fields.signatureLabel}
                        onChange={(e) => setFields((p) => ({ ...p, signatureLabel: e.target.value }))}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                        placeholder="Signature label"
                      />
                      <input
                        type="text"
                        value={fields.stampLabel}
                        onChange={(e) => setFields((p) => ({ ...p, stampLabel: e.target.value }))}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg focus:outline-none focus:border-royalblue"
                        placeholder="Stamp label"
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* MEDIA TAB */}
            {leftTab === 'MEDIA' && (
              <div className="space-y-4">
                <div className="border border-slate-200 rounded-lg p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">Portrait Photo (Auto-Crop)</span>
                    {media.photoDataUrl && (
                      <button
                        type="button"
                        onClick={() => setMedia((p) => ({ ...p, photoDataUrl: null }))}
                        className="text-red-600 hover:underline cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 bg-royalblue text-white font-semibold rounded-lg cursor-pointer hover:bg-royalblue-dark">
                      <Upload className="w-3.5 h-3.5" />
                      Upload Photo
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => void handleMediaUpload('photo', e.target.files?.[0])}
                      />
                    </label>
                    {media.photoDataUrl && (
                      <button
                        type="button"
                        onClick={() => void handleAutoCropExistingPhoto()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 text-slate-800 font-semibold rounded-lg border border-slate-200 cursor-pointer hover:bg-slate-200"
                      >
                        <Crop className="w-3.5 h-3.5" />
                        Re-Auto-Crop
                      </button>
                    )}
                  </div>
                  {media.photoDataUrl && (
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <label className="flex items-center justify-between gap-2 text-slate-600">
                        <span>Zoom</span>
                        <span className="font-mono tabular-nums">{media.photoZoom.toFixed(2)}×</span>
                      </label>
                      <input
                        type="range"
                        min={1}
                        max={2.4}
                        step={0.05}
                        value={media.photoZoom}
                        onChange={(e) => setMedia((p) => ({ ...p, photoZoom: Number(e.target.value) }))}
                        className="w-full accent-royalblue"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-slate-600">
                          <span>Pan X</span>
                          <input
                            type="range"
                            min={-0.45}
                            max={0.45}
                            step={0.02}
                            value={media.photoOffsetX}
                            onChange={(e) => setMedia((p) => ({ ...p, photoOffsetX: Number(e.target.value) }))}
                            className="w-full accent-royalblue"
                          />
                        </label>
                        <label className="space-y-1 text-slate-600">
                          <span>Pan Y</span>
                          <input
                            type="range"
                            min={-0.45}
                            max={0.45}
                            step={0.02}
                            value={media.photoOffsetY}
                            onChange={(e) => setMedia((p) => ({ ...p, photoOffsetY: Number(e.target.value) }))}
                            className="w-full accent-royalblue"
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {([
                  ['logo', 'Authorized Organization Logo', media.logoDataUrl, 'logoDataUrl'],
                  ['signature', 'Signature Image (Transparent/White BG)', media.signatureDataUrl, 'signatureDataUrl'],
                  ['stamp', 'Authorized Stamp Image', media.stampDataUrl, 'stampDataUrl'],
                  ['frontBg', 'Official Front Card Artwork (Full BG)', media.frontBackgroundDataUrl, 'frontBackgroundDataUrl'],
                  ['backBg', 'Official Back Card Artwork (Full BG)', media.backBackgroundDataUrl, 'backBackgroundDataUrl'],
                ] as const).map(([key, label, current, field]) => (
                  <div key={key} className="border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-800 truncate">{label}</p>
                      <p className="text-[11px] text-slate-500">{current ? 'Uploaded locally' : 'Not uploaded'}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-md border border-slate-200 cursor-pointer">
                        <ImageIcon className="w-3.5 h-3.5" />
                        Upload
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => void handleMediaUpload(key, e.target.files?.[0])}
                        />
                      </label>
                      {current && (
                        <button
                          type="button"
                          onClick={() => setMedia((p) => ({ ...p, [field]: null }))}
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                          title="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* DESIGN TAB */}
            {leftTab === 'DESIGN' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Header Color</span>
                    <input
                      type="color"
                      value={style.headerColor}
                      onChange={(e) => setStyle((p) => ({ ...p, headerColor: e.target.value }))}
                      className="w-full h-9 rounded border border-slate-200 cursor-pointer"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Accent Color</span>
                    <input
                      type="color"
                      value={style.accentColor}
                      onChange={(e) => {
                        const c = e.target.value;
                        setStyle((p) => ({ ...p, accentColor: c }));
                        setElements((prev) =>
                          prev.map((el) =>
                            el.key === 'designation' || el.key === 'backHeading' ? { ...el, color: c } : el,
                          ),
                        );
                      }}
                      className="w-full h-9 rounded border border-slate-200 cursor-pointer"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Background</span>
                    <input
                      type="color"
                      value={style.backgroundColor}
                      onChange={(e) => setStyle((p) => ({ ...p, backgroundColor: e.target.value }))}
                      className="w-full h-9 rounded border border-slate-200 cursor-pointer"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">Secondary BG</span>
                    <input
                      type="color"
                      value={style.backgroundSecondary}
                      onChange={(e) => setStyle((p) => ({ ...p, backgroundSecondary: e.target.value }))}
                      className="w-full h-9 rounded border border-slate-200 cursor-pointer"
                    />
                  </label>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Font Family (Hindi &amp; English)</label>
                  <select
                    value={style.fontFamily}
                    onChange={(e) => setStyle((p) => ({ ...p, fontFamily: e.target.value as IdCardFontFamily }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="PLUS_JAKARTA">Plus Jakarta Sans + Devanagari</option>
                    <option value="NOTO_DEVANAGARI">Noto Sans Devanagari (Hindi Primary)</option>
                    <option value="GEORGIA">Georgia Serif + Devanagari</option>
                    <option value="SYSTEM">System Sans + Devanagari</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Photo Frame Shape</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['ROUNDED', 'RECT', 'CIRCLE'] as const).map((shape) => (
                      <button
                        key={shape}
                        type="button"
                        onClick={() => setStyle((p) => ({ ...p, photoShape: shape }))}
                        className={`py-2 rounded-lg border font-semibold cursor-pointer ${
                          style.photoShape === shape
                            ? 'bg-royalblue text-white border-royalblue'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {shape === 'ROUNDED' ? 'Rounded' : shape === 'RECT' ? 'Square' : 'Circle'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-100">
                  {([
                    ['useGradientBg', 'Subtle gradient background'],
                    ['showHeaderBand', 'Show header color band'],
                    ['showFooterBand', 'Show footer color band'],
                    ['showBorder', 'Show outer border'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={style[key]}
                        onChange={(e) => setStyle((p) => ({ ...p, [key]: e.target.checked }))}
                        className="w-4 h-4 accent-royalblue"
                      />
                      {label}
                    </label>
                  ))}
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={style.isSample}
                      onChange={(e) => handleToggleSample(e.target.checked)}
                      className="w-4 h-4 accent-red-600"
                    />
                    Show SAMPLE watermark
                  </label>
                  <input
                    type="text"
                    value={style.watermarkText}
                    onChange={(e) => setStyle((p) => ({ ...p, watermarkText: e.target.value }))}
                    placeholder="Watermark label (e.g. SAMPLE)"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            )}

            {/* LAYERS TAB */}
            {leftTab === 'LAYERS' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-semibold text-slate-800">{activeSide} Side Elements</span>
                  <button
                    type="button"
                    onClick={handleResetLayout}
                    className="inline-flex items-center gap-1 text-royalblue font-semibold hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Positions
                  </button>
                </div>
                {elements
                  .filter((el) => el.side === activeSide)
                  .map((el) => {
                    const active = selectedKey === el.key;
                    return (
                      <div
                        key={`${el.side}-${el.key}`}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer ${
                          active ? 'bg-blue-50 border-royalblue' : 'bg-white border-slate-200 hover:bg-slate-50'
                        }`}
                        onClick={() => setSelectedKey(el.key)}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="font-medium text-slate-800 truncate">{el.label}</span>
                        </div>
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setElements((prev) =>
                              prev.map((item) =>
                                item.key === el.key && item.side === activeSide
                                  ? { ...item, visible: !item.visible }
                                  : item,
                              ),
                            );
                          }}
                          className="p-1 text-slate-600 hover:text-royalblue cursor-pointer"
                          title={el.visible ? 'Hide element' : 'Show element'}
                        >
                          {el.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* BATCH TAB */}
            {leftTab === 'BATCH' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">
                    Multiple Card Queue ({batchRecords.length})
                  </span>
                  <button
                    type="button"
                    onClick={handleAddCurrentToBatch}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-royalblue text-white font-semibold rounded-lg cursor-pointer hover:bg-royalblue-dark"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Current
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-slate-600">
                    CSV Import (Name,Father,DOB,Role,ID,Mobile,Validity,Address,QR)
                  </label>
                  <textarea
                    rows={3}
                    value={csvDraft}
                    onChange={(e) => setCsvDraft(e.target.value)}
                    placeholder="Ravi Kumar,Sohan Lal,01/05/2008,Class 10,SCH-01,9999999999,Mar 2027,Jaipur"
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={handleImportCsv}
                    className="w-full py-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg font-semibold text-slate-800 cursor-pointer"
                  >
                    Import CSV Rows
                  </button>
                </div>

                {batchRecords.length === 0 ? (
                  <p className="text-slate-500 text-center py-4 border border-dashed border-slate-200 rounded-lg">
                    No cards in batch yet. Click &ldquo;Add Current&rdquo; or paste CSV rows above to generate multiple ID cards at once.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {batchRecords.map((rec, idx) => (
                      <div key={rec.id} className="flex items-center justify-between gap-2 px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-800 truncate">
                            {idx + 1}. {rec.holderName || 'Untitled'}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono truncate">{rec.idNumber}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setBatchRecords((p) => p.filter((x) => x.id !== rec.id))}
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                          title="Remove from batch"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {batchRecords.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setBatchPdfMode('A4_SHEET')}
                        className={`py-1.5 rounded-md border font-semibold cursor-pointer ${
                          batchPdfMode === 'A4_SHEET' ? 'bg-royalblue text-white border-royalblue' : 'bg-white text-slate-700 border-slate-200'
                        }`}
                      >
                        A4 Cut-Sheet
                      </button>
                      <button
                        type="button"
                        onClick={() => setBatchPdfMode('CR80_PAGES')}
                        className={`py-1.5 rounded-md border font-semibold cursor-pointer ${
                          batchPdfMode === 'CR80_PAGES' ? 'bg-royalblue text-white border-royalblue' : 'bg-white text-slate-700 border-slate-200'
                        }`}
                      >
                        CR80 Pages
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => void handleDownloadBatchZip()}
                        className="inline-flex items-center justify-center gap-1 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg cursor-pointer"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        Batch ZIP
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDownloadBatchPdf()}
                        className="inline-flex items-center justify-center gap-1 py-2 bg-saffron hover:bg-saffron-dark text-white font-semibold rounded-lg cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Batch PDF
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* CENTER PANEL: Interactive Drag/Resize Canvas Stage */}
        <section className="xl:col-span-5 space-y-3">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            {/* Side Switch + Zoom + Guides */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex p-1 bg-slate-100 rounded-lg text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSide('FRONT');
                    setSelectedKey('holderName');
                  }}
                  className={`px-3.5 py-1.5 rounded-md cursor-pointer ${
                    activeSide === 'FRONT' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Front Side
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSide('BACK');
                    setSelectedKey('backTerms');
                  }}
                  className={`px-3.5 py-1.5 rounded-md cursor-pointer ${
                    activeSide === 'BACK' ? 'bg-white text-royalblue shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Back Side
                </button>
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setShowGuides((g) => !g)}
                  className={`px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer ${
                    showGuides ? 'bg-blue-50 border-royalblue/30 text-royalblue' : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  Guides
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
                  title="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono tabular-nums text-[11px] text-slate-600 w-10 text-center">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer"
                  title="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Canvas Stage */}
            <div className="bg-slate-100 rounded-xl p-4 sm:p-6 flex items-center justify-center overflow-auto min-h-[360px]">
              <div
                ref={stageWrapperRef}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                style={{ width: '100%', maxWidth: `${stageMaxWidth}px`, aspectRatio: aspectRatioCss }}
                className="relative shadow-lg bg-white rounded-lg overflow-hidden select-none touch-none cursor-move"
              >
                <canvas
                  ref={mainCanvasRef}
                  className="w-full h-full block pointer-events-none"
                />
                {/* Interactive Resize Handle for Selected Element */}
                {showGuides && selectedElement && selectedElement.visible && (
                  <div
                    style={{
                      left: `${(selectedElement.x + selectedElement.w) * 100}%`,
                      top: `${(selectedElement.y + selectedElement.h) * 100}%`,
                    }}
                    className="absolute w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 bg-saffron border-2 border-white rounded-xs shadow cursor-nwse-resize"
                    title="Drag corner to resize selected element"
                  />
                )}
              </div>
            </div>

            {/* Selected Element Inspector Toolbar */}
            <div className="border-t border-slate-100 pt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              {selectedElement ? (
                <>
                  <span className="font-semibold text-royalblue truncate">
                    Selected: {selectedElement.label}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updateSelectedElement({ align: 'left' })}
                      className={`p-1.5 rounded border cursor-pointer ${selectedElement.align === 'left' ? 'bg-royalblue text-white border-royalblue' : 'border-slate-200 text-slate-600'}`}
                      title="Align text left"
                    >
                      <AlignLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSelectedElement({ align: 'center' })}
                      className={`p-1.5 rounded border cursor-pointer ${selectedElement.align === 'center' ? 'bg-royalblue text-white border-royalblue' : 'border-slate-200 text-slate-600'}`}
                      title="Align text center"
                    >
                      <AlignCenter className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSelectedElement({ align: 'right' })}
                      className={`p-1.5 rounded border cursor-pointer ${selectedElement.align === 'right' ? 'bg-royalblue text-white border-royalblue' : 'border-slate-200 text-slate-600'}`}
                      title="Align text right"
                    >
                      <AlignRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSelectedElement({ x: Number(((1 - selectedElement.w) / 2).toFixed(4)) })}
                      className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium cursor-pointer"
                    >
                      Center Box
                    </button>
                    <input
                      type="number"
                      min={10}
                      max={64}
                      value={selectedElement.fontSize}
                      onChange={(e) => updateSelectedElement({ fontSize: Math.max(10, Math.min(64, Number(e.target.value) || 16)) })}
                      className="w-14 px-1.5 py-1 border border-slate-200 rounded font-mono tabular-nums text-center"
                      title="Font size (px at 300 DPI)"
                    />
                    <input
                      type="color"
                      value={selectedElement.color}
                      onChange={(e) => updateSelectedElement({ color: e.target.value })}
                      className="w-7 h-7 rounded border border-slate-200 cursor-pointer"
                      title="Element color"
                    />
                    <button
                      type="button"
                      onClick={() => updateSelectedElement({ bold: !selectedElement.bold })}
                      className={`px-2 py-1 rounded border font-bold cursor-pointer ${selectedElement.bold ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-700'}`}
                    >
                      B
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-slate-500">
                  Click any element on the card to drag, resize from the corner handle, or adjust alignment and font size.
                </p>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-500 text-center tabular-nums">
            Tip: Drag elements directly on the card · Orange square resizes · Front &amp; Back share identical {dims.widthMm} × {dims.heightMm} mm CR80 output dimensions.
          </p>
        </section>

        {/* RIGHT PANEL: Front/Back Thumbnails, Exports, Private Save & Epson Dispatch */}
        <section className="xl:col-span-3 space-y-4">
          {/* Dual Thumbnails */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <h2 className="text-sm font-bold text-royalblue">Front &amp; Back Live Preview</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setActiveSide('FRONT')}
                className={`text-left space-y-1 cursor-pointer group ${activeSide === 'FRONT' ? '' : 'opacity-80 hover:opacity-100'}`}
              >
                <div
                  style={{ aspectRatio: aspectRatioCss }}
                  className={`w-full rounded-md overflow-hidden border ${activeSide === 'FRONT' ? 'border-saffron ring-2 ring-saffron/20' : 'border-slate-200'}`}
                >
                  <canvas ref={frontThumbCanvasRef} className="w-full h-full block" />
                </div>
                <p className="text-[11px] font-semibold text-slate-700 text-center">Front</p>
              </button>
              <button
                type="button"
                onClick={() => setActiveSide('BACK')}
                className={`text-left space-y-1 cursor-pointer group ${activeSide === 'BACK' ? '' : 'opacity-80 hover:opacity-100'}`}
              >
                <div
                  style={{ aspectRatio: aspectRatioCss }}
                  className={`w-full rounded-md overflow-hidden border ${activeSide === 'BACK' ? 'border-saffron ring-2 ring-saffron/20' : 'border-slate-200'}`}
                >
                  <canvas ref={backThumbCanvasRef} className="w-full h-full block" />
                </div>
                <p className="text-[11px] font-semibold text-slate-700 text-center">Back</p>
              </button>
            </div>
          </div>

          {/* Export Downloads */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
            <h2 className="text-sm font-bold text-royalblue">Export (300 DPI CR80)</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleDownloadFrontJpg()}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-200 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                Front JPG
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadBackJpg()}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-200 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                Back JPG
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadBothJpg()}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              Download Both JPG (ZIP)
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-3 bg-royalblue hover:bg-royalblue-dark text-white rounded-lg text-xs font-semibold cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              Download Print-Ready PDF
            </button>
            <button
              type="button"
              onClick={() => void handleSavePrivately()}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-white hover:bg-slate-50 text-royalblue border border-royalblue/30 rounded-lg text-xs font-semibold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Privately to Counter Storage
            </button>
            <button
              type="button"
              onClick={() => void handleOpenPrintPreview()}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-3 bg-saffron hover:bg-saffron-dark text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Preview &amp; Print on Epson L8050
            </button>
          </div>

          {/* Private Saved Cards List (Isolated Session / Admin View) */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-royalblue inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" />
                {isAdmin ? 'Private Saved Cards' : 'My Session Cards'}
              </h2>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">{savedRecords.length}</span>
            </div>
            {savedRecords.length === 0 ? (
              <p className="text-xs text-slate-500">
                Cards saved privately appear here only for your isolated session{isAdmin ? ' and Admin' : ''}.
              </p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {savedRecords.map((rec) => (
                  <div key={rec.id} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">{rec.holder_label || rec.card_code}</p>
                        <p className="text-slate-500 font-mono truncate">
                          {rec.card_code} · {rec.orientation} {rec.is_sample ? '· SAMPLE' : ''}
                        </p>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteSavedRecord(rec.id)}
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                          title="Delete saved card"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {rec.has_front_jpg && (
                        <button
                          type="button"
                          onClick={() => void handleDownloadSavedFile(rec.card_code, 'front')}
                          className="px-2 py-1 bg-white border border-slate-200 rounded font-medium hover:text-royalblue cursor-pointer"
                        >
                          Front
                        </button>
                      )}
                      {rec.has_back_jpg && (
                        <button
                          type="button"
                          onClick={() => void handleDownloadSavedFile(rec.card_code, 'back')}
                          className="px-2 py-1 bg-white border border-slate-200 rounded font-medium hover:text-royalblue cursor-pointer"
                        >
                          Back
                        </button>
                      )}
                      {rec.has_pdf && (
                        <button
                          type="button"
                          onClick={() => void handleDownloadSavedFile(rec.card_code, 'pdf')}
                          className="px-2 py-1 bg-white border border-slate-200 rounded font-medium hover:text-royalblue cursor-pointer"
                        >
                          PDF
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* EPSON L8050 PRINT PREVIEW & MANUAL FLIPPING MODAL */}
      {printPreviewOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-3xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-extrabold text-royalblue">
                  Epson L8050 Print Preview &amp; Manual Flipping Guide
                </h2>
                <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                  Printer: {epsonPrinterName} · CR80 PVC 86 × 54 mm · 300 DPI · 100% Scale · White Coated PVC 0.76 mm
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPrintPreviewOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {orientation === 'PORTRAIT' && (
              <div className="bg-blue-50 border border-blue-200 text-royalblue text-xs px-3.5 py-2.5 rounded-lg">
                Your card is designed in <strong>Portrait (54 × 86 mm)</strong>. When sending to the Epson L8050 physical ID Card Tray, this studio automatically rotates both sides 90° clockwise onto an exact 86 × 54 mm Landscape tray sheet with zero clipping or scaling.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <p className="text-xs font-bold text-slate-800">Pass 1 — Front Side</p>
                <div className="bg-slate-100 rounded-lg p-3 flex items-center justify-center border border-slate-200">
                  {frontPreviewUrl && (
                    <img
                      src={frontPreviewUrl}
                      alt="Front ID card preview"
                      className="max-h-56 w-auto rounded shadow-sm"
                    />
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-bold text-slate-800">Pass 2 — Back Side</p>
                <div className="bg-slate-100 rounded-lg p-3 flex items-center justify-center border border-slate-200">
                  {backPreviewUrl && (
                    <img
                      src={backPreviewUrl}
                      alt="Back ID card preview"
                      className="max-h-56 w-auto rounded shadow-sm"
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Step-by-Step Single-Sided Manual Flip Instructions */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs text-slate-700">
              <p className="font-bold text-slate-900 inline-flex items-center gap-1.5">
                <FlipHorizontal2 className="w-4 h-4 text-saffron" />
                Manual Front / Back Flipping Instructions (Single-Sided Epson L8050 Tray)
              </p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Insert the white inkjet-coated PVC card (0.76 mm) flat inside the Epson L8050 ID Card Tray — do not force it.</li>
                <li>Set Epson driver to <strong>Card 54 × 86 mm · Landscape · 100% Scale (No Fit)</strong> and click <strong>Print Front Side</strong>.</li>
                <li>Let the ink dry for ~15–20 seconds after the tray ejects so the surface does not smudge.</li>
                <li>Keep the <strong>same top edge</strong> facing into the tray, flip the PVC card left-to-right (like turning a book page) with the blank side facing up.</li>
                <li>Re-insert the tray smoothly aligned with the white alignment arrows, tick the confirmation box below, and click <strong>Print Back Side</strong>.</li>
              </ol>
            </div>

            {isAdmin && adminToken ? (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-600">
                    Agent: <strong className={agentOnline ? 'text-emerald-700' : 'text-amber-700'}>{agentOnline ? 'Online' : 'Offline (Job will queue)'}</strong> · Epson L8050:{' '}
                    <strong className={epsonOnline ? 'text-emerald-700' : 'text-amber-700'}>{epsonOnline ? 'Online' : 'Not detected'}</strong>
                  </span>
                  <select
                    value={printQuality}
                    onChange={(e) => setPrintQuality(e.target.value as 'STANDARD' | 'HIGH' | 'BEST_PHOTO')}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="STANDARD">Standard</option>
                    <option value="HIGH">High Quality</option>
                    <option value="BEST_PHOTO">Best Photo</option>
                  </select>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as 'CASH' | 'UPI_QR' | 'UNPAID')}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="CASH">Accounting: Cash</option>
                    <option value="UPI_QR">Accounting: UPI QR</option>
                    <option value="UNPAID">Accounting: Unpaid</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={traySafetyChecked}
                    onChange={(e) => setTraySafetyChecked(e.target.checked)}
                    className="w-4 h-4 accent-royalblue"
                  />
                  I confirm Epson L8050 ID Card Tray &amp; white inkjet-coated PVC card (0.76 mm) are loaded properly.
                </label>

                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualFlipConfirmed}
                    onChange={(e) => setManualFlipConfirmed(e.target.checked)}
                    className="w-4 h-4 accent-saffron"
                  />
                  Before printing Back: I have waited for Front to dry and manually flipped the PVC card left-to-right.
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleDispatchEpsonSide('FRONT')}
                    className="inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-royalblue hover:bg-royalblue-dark text-white text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    Print Front Side (Epson L8050)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDispatchEpsonSide('BACK')}
                    className="inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-saffron hover:bg-saffron-dark text-white text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    Print Back Side (After Manual Flip)
                  </button>
                </div>
                {frontDispatchedJobCode && (
                  <p className="text-[11px] text-emerald-800 font-medium">
                    Front pass queued as <span className="font-mono">{frontDispatchedJobCode}</span>. Flip the card manually before sending Back.
                  </p>
                )}
              </div>
            ) : (
              <div className="bg-amber-50 border border-amber-200 text-amber-950 text-xs px-4 py-3 rounded-lg space-y-2">
                <p className="font-semibold">
                  Counter Printing Requires Admin Approval
                </p>
                <p>
                  Download the Print-Ready PDF or save your card privately, then ask the AVIRAJ Counter operator to print it on the Epson L8050 PVC printer. Nothing prints automatically.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf()}
                    className="px-3 py-1.5 bg-royalblue text-white font-semibold rounded-md cursor-pointer"
                  >
                    Download Print-Ready PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSavePrivately()}
                    className="px-3 py-1.5 bg-white border border-royalblue/30 text-royalblue font-semibold rounded-md cursor-pointer"
                  >
                    Save Privately
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
