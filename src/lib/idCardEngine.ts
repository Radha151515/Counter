import QRCode from 'qrcode';
import { PDFDocument, degrees } from 'pdf-lib';
import { injectJpegDpiMetadata } from './pvcImageProcessing';
import { createStoredZipBytes } from './whatsappScannerEngine';

// Exact physical CR80 PVC ID card dimensions (300 DPI)
export const CR80_MM = { width: 86, height: 54 } as const;
export const CR80_DPI = 300;
export const CR80_PX_LANDSCAPE = { width: 1016, height: 638 } as const;
export const CR80_PX_PORTRAIT = { width: 638, height: 1016 } as const;
export const MM_TO_PT = 72 / 25.4;

export type IdCardOrientation = 'LANDSCAPE' | 'PORTRAIT';
export type IdCardSide = 'FRONT' | 'BACK';

export type IdCardCategory =
  | 'CSC_VLE'
  | 'SBI_BC'
  | 'SCHOOL_STUDENT'
  | 'SCHOOL_STAFF'
  | 'COACHING_STUDENT'
  | 'COACHING_FACULTY'
  | 'GOVT_EMPLOYEE'
  | 'FARMER_ID'
  | 'BUSINESS_EMPLOYEE'
  | 'CUSTOM';

export type IdCardFontFamily = 'PLUS_JAKARTA' | 'NOTO_DEVANAGARI' | 'GEORGIA' | 'SYSTEM';

export type IdCardElementKey =
  | 'orgLogo'
  | 'orgName'
  | 'cardSubtitle'
  | 'photo'
  | 'holderName'
  | 'fatherName'
  | 'designation'
  | 'dob'
  | 'idNumber'
  | 'mobile'
  | 'validity'
  | 'address'
  | 'qrCode'
  | 'barcode'
  | 'signature'
  | 'stamp'
  | 'backHeading'
  | 'backTerms'
  | 'backContact'
  | 'backQr'
  | 'backSignature';

export interface IdCardElementLayout {
  key: IdCardElementKey;
  label: string;
  side: IdCardSide;
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number; // 0..1 normalized
  h: number; // 0..1 normalized
  fontSize: number; // px at 300 DPI canvas (1016px wide landscape or 638px wide portrait)
  color: string;
  align: 'left' | 'center' | 'right';
  bold: boolean;
  visible: boolean;
}

export interface IdCardDataFields {
  organizationName: string;
  cardSubtitle: string;
  holderName: string;
  fatherName: string;
  dob: string;
  designation: string;
  idNumber: string;
  mobile: string;
  validity: string;
  address: string;
  qrPayload: string;
  barcodeValue: string;
  backHeading: string;
  backTerms: string;
  backContact: string;
  signatureLabel: string;
  stampLabel: string;
}

export interface IdCardMediaAssets {
  photoDataUrl: string | null;
  photoZoom: number; // 1..2.5
  photoOffsetX: number; // -0.5..0.5
  photoOffsetY: number; // -0.5..0.5
  logoDataUrl: string | null;
  signatureDataUrl: string | null;
  stampDataUrl: string | null;
  frontBackgroundDataUrl: string | null;
  backBackgroundDataUrl: string | null;
}

export interface IdCardDesignStyle {
  backgroundColor: string;
  backgroundSecondary: string;
  useGradientBg: boolean;
  headerColor: string;
  headerTextColor: string;
  accentColor: string;
  borderColor: string;
  showBorder: boolean;
  showHeaderBand: boolean;
  showFooterBand: boolean;
  fontFamily: IdCardFontFamily;
  photoShape: 'ROUNDED' | 'RECT' | 'CIRCLE';
  watermarkText: string;
  isSample: boolean;
  authAttested: boolean;
}

export interface IdCardTemplateMeta {
  id: IdCardCategory;
  name: string;
  hindiName: string;
  group: 'SPECIAL' | 'EDUCATION' | 'GOVT_WORK' | 'CUSTOM';
  restricted: boolean;
  defaultOrientation: IdCardOrientation;
  disclaimer: string;
  defaultFields: IdCardDataFields;
  defaultStyle: Omit<IdCardDesignStyle, 'authAttested'>;
}

export interface IdCardBatchRecord {
  id: string;
  holderName: string;
  fatherName: string;
  dob: string;
  designation: string;
  idNumber: string;
  mobile: string;
  validity: string;
  address: string;
  qrPayload: string;
  barcodeValue: string;
  photoDataUrl: string | null;
}

export interface CardDimensions {
  widthPx: number;
  heightPx: number;
  widthMm: number;
  heightMm: number;
  widthPt: number;
  heightPt: number;
}

export function getCardDimensions(orientation: IdCardOrientation): CardDimensions {
  if (orientation === 'PORTRAIT') {
    return {
      widthPx: CR80_PX_PORTRAIT.width,
      heightPx: CR80_PX_PORTRAIT.height,
      widthMm: CR80_MM.height,
      heightMm: CR80_MM.width,
      widthPt: CR80_MM.height * MM_TO_PT,
      heightPt: CR80_MM.width * MM_TO_PT,
    };
  }
  return {
    widthPx: CR80_PX_LANDSCAPE.width,
    heightPx: CR80_PX_LANDSCAPE.height,
    widthMm: CR80_MM.width,
    heightMm: CR80_MM.height,
    widthPt: CR80_MM.width * MM_TO_PT,
    heightPt: CR80_MM.height * MM_TO_PT,
  };
}

export const RESTRICTED_CATEGORIES: IdCardCategory[] = [
  'CSC_VLE',
  'SBI_BC',
  'GOVT_EMPLOYEE',
  'FARMER_ID',
];

export function isRestrictedCategory(category: IdCardCategory): boolean {
  return RESTRICTED_CATEGORIES.includes(category);
}

// ============================================================================
// 10 TEMPLATE PRESETS (NO FABRICATED LOGOS, SEALS, OR GOVT AUTHORIZATION)
// ============================================================================
export const ID_CARD_TEMPLATES: IdCardTemplateMeta[] = [
  {
    id: 'CSC_VLE',
    name: 'CSC VLE / Operator ID',
    hindiName: 'सीएससी वीएलई / ऑपरेटर आईडी',
    group: 'SPECIAL',
    restricted: true,
    defaultOrientation: 'LANDSCAPE',
    disclaimer:
      'Authorized CSC operator template only. Upload your own authorized logo or official card artwork. Do not fabricate CSC authorization or ID numbers.',
    defaultFields: {
      organizationName: 'YOUR AUTHORIZED CENTER NAME',
      cardSubtitle: 'VLE / Operator Identity Card (Template)',
      holderName: 'राजेश शर्मा / Rajesh Sharma',
      fatherName: 'मोहनलाल शर्मा',
      dob: '15/08/1992',
      designation: 'VLE / Operator',
      idNumber: 'SAMPLE-0000-0000',
      mobile: '0000000000',
      validity: 'Dec 2027',
      address: 'Village / Ward, Tehsil, District, Rajasthan',
      qrPayload: 'SAMPLE CARD | NOT OFFICIAL | Replace with authorized data',
      barcodeValue: 'SAMPLE0001',
      backHeading: 'महत्वपूर्ण सूचना / Instructions',
      backTerms:
        '1. यह कार्ड केवल अधिकृत केंद्र संचालक द्वारा जारी डेटा से उपयोग करें।\n2. Replace sample text with verified operator details.\n3. If found, please return to the issuing center.',
      backContact: 'Issuing Office: Enter Authorized Address & Phone',
      signatureLabel: 'Authorized Signatory',
      stampLabel: 'Authorized Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#EFF6FF',
      useGradientBg: true,
      headerColor: '#1E3A8A',
      headerTextColor: '#FFFFFF',
      accentColor: '#FF6B00',
      borderColor: '#1E3A8A',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE · NOT OFFICIAL',
      isSample: true,
    },
  },
  {
    id: 'SBI_BC',
    name: 'SBI BC / CSP / Bank Mitra',
    hindiName: 'बैंक बीसी / सीएसपी / बैंक मित्र',
    group: 'SPECIAL',
    restricted: true,
    defaultOrientation: 'LANDSCAPE',
    disclaimer:
      'Editable layout for authorized BC / CSP / Bank Mitra operators only. Upload your officially issued logo & artwork. No bank logo, seal, or authorization is included.',
    defaultFields: {
      organizationName: 'AUTHORIZED BC / CSP POINT',
      cardSubtitle: 'Business Correspondent / Bank Mitra (Template)',
      holderName: 'अमित कुमार / Amit Kumar',
      fatherName: 'सुरेश कुमार',
      dob: '10/04/1990',
      designation: 'Bank Mitra / BC Operator',
      idNumber: 'SAMPLE-CSP-0001',
      mobile: '0000000000',
      validity: 'Mar 2027',
      address: 'CSP Location, Block / District, State - PIN',
      qrPayload: 'SAMPLE BC TEMPLATE | NOT OFFICIAL',
      barcodeValue: 'SAMPLEBC01',
      backHeading: 'बैंकिंग सेवा निर्देश / Guidelines',
      backTerms:
        '1. Upload authorized BC corporate logo & official card artwork only.\n2. Do not fabricate bank authorization, KO code or signatures.\n3. If found, return to the issuing branch/office.',
      backContact: 'Linked Branch / Office: Enter Authorized Contact',
      signatureLabel: 'Issuing Authority',
      stampLabel: 'Authorized Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F0F9FF',
      useGradientBg: true,
      headerColor: '#0C4A6E',
      headerTextColor: '#FFFFFF',
      accentColor: '#0284C7',
      borderColor: '#0C4A6E',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE · NOT OFFICIAL',
      isSample: true,
    },
  },
  {
    id: 'SCHOOL_STUDENT',
    name: 'School Student ID',
    hindiName: 'स्कूल विद्यार्थी पहचान पत्र',
    group: 'EDUCATION',
    restricted: false,
    defaultOrientation: 'PORTRAIT',
    disclaimer: 'Customizable student ID layout supporting Hindi and English details.',
    defaultFields: {
      organizationName: 'सरस्वती विद्या मंदिर / Vidya Mandir',
      cardSubtitle: 'Student Identity Card · Session 2026–27',
      holderName: 'आर्यन वर्मा / Aryan Verma',
      fatherName: 'विजय वर्मा',
      dob: '22/05/2012',
      designation: 'Class 8 · Section A',
      idNumber: 'SCH-2026-104',
      mobile: '0000000000',
      validity: 'Mar 2027',
      address: 'Shastri Nagar, Jaipur, Rajasthan',
      qrPayload: 'Student: Aryan Verma | ID: SCH-2026-104',
      barcodeValue: 'SCH2026104',
      backHeading: 'School Rules / विद्यालय नियम',
      backTerms:
        '1. Students must wear this ID card daily inside campus.\n2. Non-transferable. Report loss immediately to the office.\n3. If found, kindly return to the School Office.',
      backContact: 'School Office Phone: Enter Number',
      signatureLabel: 'Principal Signature',
      stampLabel: 'School Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#FFF7ED',
      useGradientBg: true,
      headerColor: '#1E3A8A',
      headerTextColor: '#FFFFFF',
      accentColor: '#FF6B00',
      borderColor: '#1E3A8A',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE',
      isSample: true,
    },
  },
  {
    id: 'SCHOOL_STAFF',
    name: 'School Teacher / Staff ID',
    hindiName: 'शिक्षक / स्टाफ पहचान पत्र',
    group: 'EDUCATION',
    restricted: false,
    defaultOrientation: 'LANDSCAPE',
    disclaimer: 'Customizable teacher & school staff ID layout.',
    defaultFields: {
      organizationName: 'आदर्श पब्लिक स्कूल / Adarsh Public School',
      cardSubtitle: 'Faculty / Staff Identity Card',
      holderName: 'सुनीता जोशी / Sunita Joshi',
      fatherName: 'रमेश जोशी',
      dob: '04/11/1988',
      designation: 'Senior Teacher (Science)',
      idNumber: 'STF-2026-019',
      mobile: '0000000000',
      validity: 'Mar 2028',
      address: 'Civil Lines, District, Rajasthan',
      qrPayload: 'Staff: Sunita Joshi | ID: STF-2026-019',
      barcodeValue: 'STF2026019',
      backHeading: 'Emergency & Office Info',
      backTerms:
        '1. Property of the issuing school. Must be displayed while on duty.\n2. Surrender upon completion of service or transfer.\n3. If found, please return to the administration office.',
      backContact: 'Admin Office: Enter School Address & Phone',
      signatureLabel: 'Principal / Director',
      stampLabel: 'Institution Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F8FAFC',
      useGradientBg: false,
      headerColor: '#0F172A',
      headerTextColor: '#FFFFFF',
      accentColor: '#D97706',
      borderColor: '#0F172A',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE',
      isSample: true,
    },
  },
  {
    id: 'COACHING_STUDENT',
    name: 'Coaching Student ID',
    hindiName: 'कोचिंग छात्र पहचान पत्र',
    group: 'EDUCATION',
    restricted: false,
    defaultOrientation: 'LANDSCAPE',
    disclaimer: 'Editable coaching center student ID with QR & barcode check-in support.',
    defaultFields: {
      organizationName: 'AVIRAJ COACHING CLASSES',
      cardSubtitle: 'Student Entry & Library Card',
      holderName: 'प्रिया मीणा / Priya Meena',
      fatherName: 'रामेश्वर मीणा',
      dob: '14/02/2006',
      designation: 'Batch: NEET / Foundation',
      idNumber: 'AVJC-2026-218',
      mobile: '0000000000',
      validity: 'Dec 2026',
      address: 'Main Market Road, District, Rajasthan',
      qrPayload: 'Coaching Student | ID: AVJC-2026-218',
      barcodeValue: 'AVJC2026218',
      backHeading: 'Coaching Rules / नियम',
      backTerms:
        '1. Mandatory for classroom entry, test series & library access.\n2. Duplicate card fee applies if lost or damaged.\n3. Valid only for the enrolled batch & period.',
      backContact: 'Helpdesk: Enter Coaching Phone & Timing',
      signatureLabel: 'Center Director',
      stampLabel: 'Institute Seal',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#FEF3C7',
      useGradientBg: true,
      headerColor: '#1E3A8A',
      headerTextColor: '#FFFFFF',
      accentColor: '#FF6B00',
      borderColor: '#1E3A8A',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE',
      isSample: true,
    },
  },
  {
    id: 'COACHING_FACULTY',
    name: 'Coaching Faculty ID',
    hindiName: 'कोचिंग फैकल्टी पहचान पत्र',
    group: 'EDUCATION',
    restricted: false,
    defaultOrientation: 'PORTRAIT',
    disclaimer: 'Editable faculty ID layout for coaching institutes.',
    defaultFields: {
      organizationName: 'APEX STUDY ACADEMY',
      cardSubtitle: 'Faculty Identity Card',
      holderName: 'डॉ. राहुल सिंह / Dr. Rahul Singh',
      fatherName: 'नरेंद्र सिंह',
      dob: '09/09/1987',
      designation: 'Physics Faculty',
      idNumber: 'FAC-2026-008',
      mobile: '0000000000',
      validity: 'Dec 2027',
      address: 'Sector 4, Main Road, District',
      qrPayload: 'Faculty: Dr. Rahul Singh | ID: FAC-2026-008',
      barcodeValue: 'FAC2026008',
      backHeading: 'Faculty Terms / सूचना',
      backTerms:
        '1. Official faculty identification for academic premises.\n2. Non-transferable. Return to HR upon exit.\n3. If found, please return to the academy reception.',
      backContact: 'Academy Reception: Enter Phone & Email',
      signatureLabel: 'Managing Director',
      stampLabel: 'Authorized Seal',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#EEF2FF',
      useGradientBg: true,
      headerColor: '#1E293B',
      headerTextColor: '#FFFFFF',
      accentColor: '#1E3A8A',
      borderColor: '#1E293B',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'CIRCLE',
      watermarkText: 'SAMPLE',
      isSample: true,
    },
  },
  {
    id: 'GOVT_EMPLOYEE',
    name: 'Govt Department Employee ID',
    hindiName: 'सरकारी विभाग कर्मचारी आईडी',
    group: 'GOVT_WORK',
    restricted: true,
    defaultOrientation: 'LANDSCAPE',
    disclaimer:
      'Template only for authorized departmental print requests. Upload official department artwork/logo. Do not fabricate government emblems, seals, or employee credentials.',
    defaultFields: {
      organizationName: 'DEPARTMENT NAME (AUTHORIZED ONLY)',
      cardSubtitle: 'Employee Identity Card (Template)',
      holderName: 'कर्मचारी का नाम / Employee Name',
      fatherName: 'पिता का नाम',
      dob: '01/01/1985',
      designation: 'Designation / पदनाम',
      idNumber: 'SAMPLE-EMP-000',
      mobile: '0000000000',
      validity: 'Valid Till: Enter Date',
      address: 'Office Address, District, State',
      qrPayload: 'SAMPLE TEMPLATE | NOT OFFICIAL GOVT ID',
      barcodeValue: 'SAMPLEEMP0',
      backHeading: 'आधिकारिक निर्देश / Instructions',
      backTerms:
        '1. Use only with formal authorization from the issuing department.\n2. Do not fabricate emblems, seals, or employee numbers.\n3. If found, return to the issuing office.',
      backContact: 'Issuing Office: Enter Authorized Address',
      signatureLabel: 'Issuing Authority',
      stampLabel: 'Official Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F8FAFC',
      useGradientBg: false,
      headerColor: '#14532D',
      headerTextColor: '#FFFFFF',
      accentColor: '#15803D',
      borderColor: '#14532D',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'NOTO_DEVANAGARI',
      photoShape: 'RECT',
      watermarkText: 'SAMPLE · NOT OFFICIAL',
      isSample: true,
    },
  },
  {
    id: 'FARMER_ID',
    name: 'Farmer ID Card',
    hindiName: 'किसान पहचान पत्र',
    group: 'GOVT_WORK',
    restricted: true,
    defaultOrientation: 'LANDSCAPE',
    disclaimer:
      'Template for user-supplied authorized farmer ID details or FPO/cooperative membership cards. Do not fabricate official registry credentials.',
    defaultFields: {
      organizationName: 'किसान उत्पादक संगठन / FPO Name',
      cardSubtitle: 'Farmer Membership Card (Template)',
      holderName: 'हरपाल जाट / Harpal Jat',
      fatherName: 'बद्रीप्रसाद जाट',
      dob: '12/06/1978',
      designation: 'Member / किसान सदस्य',
      idNumber: 'SAMPLE-FRM-000',
      mobile: '0000000000',
      validity: 'Dec 2028',
      address: 'Gram Panchayat, Tehsil, District, Rajasthan',
      qrPayload: 'SAMPLE FARMER CARD | NOT OFFICIAL',
      barcodeValue: 'SAMPLEFRM0',
      backHeading: 'सदस्यता विवरण / Details',
      backTerms:
        '1. यह कार्ड उपयोगकर्ता द्वारा दिए गए अधिकृत डेटा के लिए है।\n2. Replace sample details with verified FPO/cooperative records.\n3. Return if found to the issuing society office.',
      backContact: 'Society Office: Enter Contact Number',
      signatureLabel: 'Secretary / Authority',
      stampLabel: 'Society Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F0FDF4',
      useGradientBg: true,
      headerColor: '#166534',
      headerTextColor: '#FFFFFF',
      accentColor: '#EA580C',
      borderColor: '#166534',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'NOTO_DEVANAGARI',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE · NOT OFFICIAL',
      isSample: true,
    },
  },
  {
    id: 'BUSINESS_EMPLOYEE',
    name: 'Business Employee ID',
    hindiName: 'कंपनी / व्यवसाय कर्मचारी आईडी',
    group: 'GOVT_WORK',
    restricted: false,
    defaultOrientation: 'PORTRAIT',
    disclaimer: 'Clean modern employee ID card for private businesses, shops, and offices.',
    defaultFields: {
      organizationName: 'SHREE GANESH ENTERPRISES',
      cardSubtitle: 'Employee Identity Badge',
      holderName: 'विकास अग्रवाल / Vikas Agarwal',
      fatherName: 'महेश अग्रवाल',
      dob: '18/03/1995',
      designation: 'Sales Executive',
      idNumber: 'SGE-EMP-102',
      mobile: '0000000000',
      validity: 'Dec 2027',
      address: 'Industrial Area, Phase 2, District',
      qrPayload: 'Employee: Vikas Agarwal | SGE-EMP-102',
      barcodeValue: 'SGEEMP102',
      backHeading: 'Company Policy',
      backTerms:
        '1. Wear visibly while representing the company.\n2. Return immediately upon termination of employment.\n3. Report lost card to HR within 24 hours.',
      backContact: 'HR Desk: Enter Office Phone & Email',
      signatureLabel: 'Authorized Signatory',
      stampLabel: 'Company Stamp',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F1F5F9',
      useGradientBg: true,
      headerColor: '#0F172A',
      headerTextColor: '#FFFFFF',
      accentColor: '#FF6B00',
      borderColor: '#CBD5E1',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: 'SAMPLE',
      isSample: true,
    },
  },
  {
    id: 'CUSTOM',
    name: 'Custom ID Card',
    hindiName: 'कस्टम पहचान पत्र',
    group: 'CUSTOM',
    restricted: false,
    defaultOrientation: 'LANDSCAPE',
    disclaimer: 'Fully blank/editable CR80 layout for clubs, events, gyms, hostels, or libraries.',
    defaultFields: {
      organizationName: 'YOUR ORGANIZATION NAME',
      cardSubtitle: 'Member Identity Card',
      holderName: 'Full Name / पूरा नाम',
      fatherName: 'Father / Guardian Name',
      dob: 'DD/MM/YYYY',
      designation: 'Role / Designation',
      idNumber: 'ID-2026-001',
      mobile: '0000000000',
      validity: 'Dec 2027',
      address: 'Street, City, District, State - PIN',
      qrPayload: 'Custom ID | ID-2026-001',
      barcodeValue: 'ID2026001',
      backHeading: 'Terms & Conditions / शर्तें',
      backTerms:
        '1. This card remains the property of the issuing organization.\n2. Please keep this card safe and report if lost.\n3. Return to the address below if found.',
      backContact: 'Contact: Enter Phone / Address / Website',
      signatureLabel: 'Authorized Sign',
      stampLabel: 'Stamp Here',
    },
    defaultStyle: {
      backgroundColor: '#FFFFFF',
      backgroundSecondary: '#F8FAFC',
      useGradientBg: false,
      headerColor: '#1E3A8A',
      headerTextColor: '#FFFFFF',
      accentColor: '#FF6B00',
      borderColor: '#1E3A8A',
      showBorder: true,
      showHeaderBand: true,
      showFooterBand: true,
      fontFamily: 'PLUS_JAKARTA',
      photoShape: 'ROUNDED',
      watermarkText: '',
      isSample: false,
    },
  },
];

export function getTemplateById(category: IdCardCategory): IdCardTemplateMeta {
  return ID_CARD_TEMPLATES.find((t) => t.id === category) || ID_CARD_TEMPLATES[ID_CARD_TEMPLATES.length - 1];
}

// ============================================================================
// DEFAULT NORMALIZED LAYOUTS (LANDSCAPE 86x54 & PORTRAIT 54x86)
// ============================================================================
export function createDefaultElements(
  orientation: IdCardOrientation,
  accentColor = '#1E3A8A',
  headerTextColor = '#FFFFFF',
): IdCardElementLayout[] {
  if (orientation === 'PORTRAIT') {
    return [
      // FRONT (638 x 1016)
      { key: 'orgLogo', label: 'Org Logo', side: 'FRONT', x: 0.05, y: 0.025, w: 0.16, h: 0.10, fontSize: 16, color: headerTextColor, align: 'center', bold: true, visible: true },
      { key: 'orgName', label: 'Organization Name', side: 'FRONT', x: 0.23, y: 0.032, w: 0.72, h: 0.055, fontSize: 28, color: headerTextColor, align: 'left', bold: true, visible: true },
      { key: 'cardSubtitle', label: 'Card Title', side: 'FRONT', x: 0.23, y: 0.088, w: 0.72, h: 0.035, fontSize: 17, color: '#E2E8F0', align: 'left', bold: false, visible: true },
      { key: 'photo', label: 'Portrait Photo', side: 'FRONT', x: 0.30, y: 0.165, w: 0.40, h: 0.295, fontSize: 16, color: '#0F172A', align: 'center', bold: false, visible: true },
      { key: 'holderName', label: 'Full Name', side: 'FRONT', x: 0.06, y: 0.478, w: 0.88, h: 0.052, fontSize: 31, color: '#0F172A', align: 'center', bold: true, visible: true },
      { key: 'designation', label: 'Designation / Class', side: 'FRONT', x: 0.06, y: 0.530, w: 0.88, h: 0.036, fontSize: 22, color: accentColor, align: 'center', bold: true, visible: true },
      { key: 'idNumber', label: 'ID Number', side: 'FRONT', x: 0.07, y: 0.580, w: 0.86, h: 0.036, fontSize: 21, color: '#0F172A', align: 'left', bold: true, visible: true },
      { key: 'fatherName', label: "Father's Name", side: 'FRONT', x: 0.07, y: 0.620, w: 0.86, h: 0.035, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
      { key: 'dob', label: 'DOB', side: 'FRONT', x: 0.07, y: 0.658, w: 0.44, h: 0.034, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
      { key: 'validity', label: 'Validity', side: 'FRONT', x: 0.52, y: 0.658, w: 0.41, h: 0.034, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
      { key: 'mobile', label: 'Mobile', side: 'FRONT', x: 0.07, y: 0.696, w: 0.86, h: 0.034, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
      { key: 'address', label: 'Address', side: 'FRONT', x: 0.07, y: 0.734, w: 0.86, h: 0.068, fontSize: 17, color: '#475569', align: 'left', bold: false, visible: true },
      { key: 'qrCode', label: 'QR Code', side: 'FRONT', x: 0.07, y: 0.815, w: 0.24, h: 0.148, fontSize: 14, color: '#0F172A', align: 'center', bold: false, visible: true },
      { key: 'signature', label: 'Signature', side: 'FRONT', x: 0.36, y: 0.840, w: 0.30, h: 0.115, fontSize: 14, color: '#334155', align: 'center', bold: false, visible: true },
      { key: 'stamp', label: 'Stamp', side: 'FRONT', x: 0.70, y: 0.822, w: 0.23, h: 0.138, fontSize: 13, color: '#334155', align: 'center', bold: false, visible: true },
      { key: 'barcode', label: 'Barcode', side: 'FRONT', x: 0.10, y: 0.900, w: 0.80, h: 0.070, fontSize: 14, color: '#0F172A', align: 'center', bold: false, visible: false },
      // BACK (638 x 1016)
      { key: 'backHeading', label: 'Back Heading', side: 'BACK', x: 0.07, y: 0.06, w: 0.86, h: 0.055, fontSize: 27, color: accentColor, align: 'center', bold: true, visible: true },
      { key: 'backTerms', label: 'Terms & Instructions', side: 'BACK', x: 0.08, y: 0.15, w: 0.84, h: 0.28, fontSize: 20, color: '#1E293B', align: 'left', bold: false, visible: true },
      { key: 'backQr', label: 'Back QR Code', side: 'BACK', x: 0.32, y: 0.45, w: 0.36, h: 0.225, fontSize: 14, color: '#0F172A', align: 'center', bold: false, visible: true },
      { key: 'barcode', label: 'Barcode', side: 'BACK', x: 0.10, y: 0.695, w: 0.80, h: 0.095, fontSize: 16, color: '#0F172A', align: 'center', bold: false, visible: true },
      { key: 'backSignature', label: 'Authorized Sign', side: 'BACK', x: 0.56, y: 0.805, w: 0.36, h: 0.095, fontSize: 14, color: '#334155', align: 'center', bold: false, visible: true },
      { key: 'backContact', label: 'Office Contact', side: 'BACK', x: 0.07, y: 0.915, w: 0.86, h: 0.055, fontSize: 17, color: '#FFFFFF', align: 'center', bold: true, visible: true },
    ];
  }

  // LANDSCAPE (1016 x 638)
  return [
    // FRONT
    { key: 'orgLogo', label: 'Org Logo', side: 'FRONT', x: 0.03, y: 0.032, w: 0.105, h: 0.165, fontSize: 16, color: headerTextColor, align: 'center', bold: true, visible: true },
    { key: 'orgName', label: 'Organization Name', side: 'FRONT', x: 0.15, y: 0.042, w: 0.82, h: 0.09, fontSize: 32, color: headerTextColor, align: 'left', bold: true, visible: true },
    { key: 'cardSubtitle', label: 'Card Title', side: 'FRONT', x: 0.15, y: 0.128, w: 0.82, h: 0.06, fontSize: 19, color: '#E2E8F0', align: 'left', bold: false, visible: true },
    { key: 'photo', label: 'Portrait Photo', side: 'FRONT', x: 0.04, y: 0.255, w: 0.235, h: 0.47, fontSize: 16, color: '#0F172A', align: 'center', bold: false, visible: true },
    { key: 'holderName', label: 'Full Name', side: 'FRONT', x: 0.305, y: 0.252, w: 0.50, h: 0.085, fontSize: 31, color: '#0F172A', align: 'left', bold: true, visible: true },
    { key: 'designation', label: 'Designation / Role', side: 'FRONT', x: 0.305, y: 0.332, w: 0.50, h: 0.062, fontSize: 21, color: accentColor, align: 'left', bold: true, visible: true },
    { key: 'idNumber', label: 'ID Number', side: 'FRONT', x: 0.305, y: 0.405, w: 0.50, h: 0.056, fontSize: 20, color: '#0F172A', align: 'left', bold: true, visible: true },
    { key: 'fatherName', label: "Father's Name", side: 'FRONT', x: 0.305, y: 0.465, w: 0.50, h: 0.056, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
    { key: 'dob', label: 'DOB', side: 'FRONT', x: 0.305, y: 0.525, w: 0.25, h: 0.055, fontSize: 18, color: '#334155', align: 'left', bold: false, visible: true },
    { key: 'validity', label: 'Validity', side: 'FRONT', x: 0.56, y: 0.525, w: 0.25, h: 0.055, fontSize: 18, color: '#334155', align: 'left', bold: false, visible: true },
    { key: 'mobile', label: 'Mobile', side: 'FRONT', x: 0.305, y: 0.585, w: 0.50, h: 0.055, fontSize: 19, color: '#334155', align: 'left', bold: false, visible: true },
    { key: 'address', label: 'Address', side: 'FRONT', x: 0.305, y: 0.648, w: 0.50, h: 0.115, fontSize: 16, color: '#475569', align: 'left', bold: false, visible: true },
    { key: 'qrCode', label: 'QR Code', side: 'FRONT', x: 0.815, y: 0.265, w: 0.155, h: 0.245, fontSize: 13, color: '#0F172A', align: 'center', bold: false, visible: true },
    { key: 'signature', label: 'Signature', side: 'FRONT', x: 0.04, y: 0.775, w: 0.235, h: 0.145, fontSize: 14, color: '#334155', align: 'center', bold: false, visible: true },
    { key: 'stamp', label: 'Stamp', side: 'FRONT', x: 0.822, y: 0.555, w: 0.142, h: 0.225, fontSize: 13, color: '#334155', align: 'center', bold: false, visible: true },
    { key: 'barcode', label: 'Barcode', side: 'FRONT', x: 0.305, y: 0.782, w: 0.655, h: 0.132, fontSize: 14, color: '#0F172A', align: 'center', bold: false, visible: true },
    // BACK
    { key: 'backHeading', label: 'Back Heading', side: 'BACK', x: 0.05, y: 0.06, w: 0.90, h: 0.09, fontSize: 29, color: accentColor, align: 'left', bold: true, visible: true },
    { key: 'backTerms', label: 'Terms & Instructions', side: 'BACK', x: 0.05, y: 0.19, w: 0.62, h: 0.43, fontSize: 20, color: '#1E293B', align: 'left', bold: false, visible: true },
    { key: 'backQr', label: 'Back QR Code', side: 'BACK', x: 0.72, y: 0.20, w: 0.22, h: 0.35, fontSize: 14, color: '#0F172A', align: 'center', bold: false, visible: true },
    { key: 'barcode', label: 'Barcode', side: 'BACK', x: 0.05, y: 0.66, w: 0.52, h: 0.18, fontSize: 16, color: '#0F172A', align: 'center', bold: false, visible: true },
    { key: 'backSignature', label: 'Authorized Sign', side: 'BACK', x: 0.67, y: 0.64, w: 0.27, h: 0.19, fontSize: 15, color: '#334155', align: 'center', bold: false, visible: true },
    { key: 'backContact', label: 'Office Contact', side: 'BACK', x: 0.04, y: 0.885, w: 0.92, h: 0.08, fontSize: 18, color: '#FFFFFF', align: 'center', bold: true, visible: true },
  ];
}

// ============================================================================
// PURE TS CODE 128B BARCODE ENCODER (ZERO EXTERNAL DEPENDENCIES)
// ============================================================================
const CODE128_PATTERNS: string[] = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100',
  '10001001100', '10011001000', '10011000100', '10001100100', '11001001000',
  '11001000100', '11000100100', '10110011100', '10011011100', '10011001110',
  '10111001100', '10011101100', '10011100110', '11001110010', '11001011100',
  '11001001110', '11011100100', '11001110100', '11101101110', '11101001100',
  '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000',
  '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
  '11000101000', '11000100010', '10110111000', '10110001110', '10001101110',
  '10111011000', '10111000110', '10001110110', '11101110110', '11010001110',
  '11000101110', '11011101000', '11011100010', '11011101110', '11101011000',
  '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100',
  '10010110000', '10010000110', '10000101100', '10000100110', '10110010000',
  '10110000100', '10011010000', '10011000010', '10000110100', '10000110010',
  '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
  '10100111100', '10010111100', '10010011110', '10111100100', '10011110100',
  '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110',
  '10111101000', '10111100010', '11110101000', '11110100010', '10111011110',
  '10111101110', '11101011110', '11110101110', '11010000100', '11010010000',
  '11010011100', '1100011101011',
];

export function encodeCode128B(rawText: string): string {
  const text = (rawText || 'ID').replace(/[^\x20-\x7E]/g, '').slice(0, 32) || 'ID';
  const startB = 104;
  let checksum = startB;
  const codes: number[] = [startB];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) - 32;
    codes.push(code);
    checksum += code * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // STOP
  return codes.map((c) => CODE128_PATTERNS[c]).join('');
}

function drawCode128B(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  color = '#0F172A',
) {
  const bits = encodeCode128B(text);
  const quiet = 10;
  const totalModules = bits.length + quiet * 2;
  const moduleW = w / totalModules;
  const labelH = Math.min(20, Math.max(12, h * 0.24));
  const barsH = Math.max(16, h - labelH - 4);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, w, h);

  ctx.fillStyle = color;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') {
      ctx.fillRect(x + (quiet + i) * moduleW, y + 3, Math.ceil(moduleW), barsH);
    }
  }

  ctx.font = `600 ${Math.round(labelH * 0.85)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(text.slice(0, 32), x + w / 2, y + h - 2, w - 8);
}

// ============================================================================
// PORTRAIT AUTO-CROP (PRESERVES FULL HEAD, HAIR & SHOULDERS)
// ============================================================================
export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = src;
  });
}

export async function autoCropPortraitDataUrl(
  sourceDataUrl: string,
  targetAspect = 0.78, // width / height portrait ratio
): Promise<string> {
  const img = await loadImageElement(sourceDataUrl);
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (!iw || !ih) return sourceDataUrl;

  // Analyze low-res thumbnail for background-vs-subject envelope so we center head/shoulders safely
  const maxDim = 180;
  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const tw = Math.max(24, Math.round(iw * scale));
  const th = Math.max(24, Math.round(ih * scale));
  const probe = document.createElement('canvas');
  probe.width = tw;
  probe.height = th;
  const pctx = probe.getContext('2d');
  if (!pctx) return sourceDataUrl;
  pctx.drawImage(img, 0, 0, tw, th);
  const data = pctx.getImageData(0, 0, tw, th).data;

  // Estimate border background RGB from outer ring median-like mean
  let br = 0;
  let bg = 0;
  let bb = 0;
  let bc = 0;
  for (let x = 0; x < tw; x++) {
    for (const y of [0, 1, th - 1]) {
      const idx = (y * tw + x) * 4;
      br += data[idx];
      bg += data[idx + 1];
      bb += data[idx + 2];
      bc++;
    }
  }
  br /= bc;
  bg /= bc;
  bb /= bc;

  let minX = tw;
  let maxX = 0;
  let minY = th;
  let maxY = 0;
  let hits = 0;

  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const idx = (y * tw + x) * 4;
      const dist = Math.hypot(data[idx] - br, data[idx + 1] - bg, data[idx + 2] - bb);
      if (dist > 34) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        hits++;
      }
    }
  }

  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;

  if (hits > tw * th * 0.06 && maxX > minX + 4 && maxY > minY + 4) {
    // Expand generously to NEVER cut hair, ears, shoulders, or clothes
    const boxW = (maxX - minX) / scale;
    const boxH = (maxY - minY) / scale;
    const cx = ((minX + maxX) / 2) / scale;
    const cy = ((minY + maxY) / 2) / scale;
    // Slight headroom bias upward
    const desiredH = Math.min(ih, Math.max(boxH * 1.18, boxW / targetAspect * 1.12));
    const desiredW = Math.min(iw, desiredH * targetAspect);
    sw = desiredW;
    sh = desiredW / targetAspect;
    if (sh > ih) {
      sh = ih;
      sw = sh * targetAspect;
    }
    sx = Math.max(0, Math.min(iw - sw, cx - sw / 2));
    sy = Math.max(0, Math.min(ih - sh, cy - sh * 0.48));
  } else {
    // Safe centered portrait crop favoring upper frame (preserves head & hair)
    const currentAspect = iw / ih;
    if (currentAspect > targetAspect) {
      sh = ih;
      sw = sh * targetAspect;
      sx = (iw - sw) / 2;
      sy = 0;
    } else {
      sw = iw;
      sh = sw / targetAspect;
      sx = 0;
      sy = Math.max(0, (ih - sh) * 0.16);
    }
  }

  const outW = 600;
  const outH = Math.round(outW / targetAspect);
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d');
  if (!octx) return sourceDataUrl;
  octx.fillStyle = '#FFFFFF';
  octx.fillRect(0, 0, outW, outH);
  octx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
  return out.toDataURL('image/jpeg', 0.96);
}

// ============================================================================
// QR CODE GENERATION
// ============================================================================
const qrCache = new Map<string, string>();

export async function getQrDataUrl(text: string, color = '#0F172A'): Promise<string> {
  const payload = (text || 'SAMPLE').trim().slice(0, 420);
  const cacheKey = `${color}::${payload}`;
  const hit = qrCache.get(cacheKey);
  if (hit) return hit;
  const dataUrl = await QRCode.toDataURL(payload, {
    width: 320,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: color, light: '#FFFFFF' },
  });
  qrCache.set(cacheKey, dataUrl);
  if (qrCache.size > 80) {
    const first = qrCache.keys().next().value;
    if (first) qrCache.delete(first);
  }
  return dataUrl;
}

// ============================================================================
// FONT FAMILY & TEXT WRAPPING HELPERS
// ============================================================================
function resolveFontFamily(family: IdCardFontFamily): string {
  switch (family) {
    case 'NOTO_DEVANAGARI':
      return '"Noto Sans Devanagari", "Plus Jakarta Sans", sans-serif';
    case 'GEORGIA':
      return 'Georgia, "Noto Sans Devanagari", serif';
    case 'SYSTEM':
      return 'system-ui, "Noto Sans Devanagari", sans-serif';
    case 'PLUS_JAKARTA':
    default:
      return '"Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif';
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  maxHeight: number,
  lineHeight: number,
  align: 'left' | 'center' | 'right',
  vCenter = false,
) {
  const paragraphs = (text || '').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }

  const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight));
  const clipped = lines.slice(0, maxLines);
  if (lines.length > maxLines && clipped.length > 0) {
    let last = clipped[clipped.length - 1];
    while (last.length > 3 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    clipped[clipped.length - 1] = `${last}…`;
  }

  const totalH = clipped.length * lineHeight;
  let startY = vCenter ? y + Math.max(0, (maxHeight - totalH) / 2) : y;
  const anchorX = align === 'center' ? x + maxWidth / 2 : align === 'right' ? x + maxWidth : x;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  for (const line of clipped) {
    ctx.fillText(line, anchorX, startY, maxWidth);
    startY += lineHeight;
  }
}

function drawLabeledField(
  ctx: CanvasRenderingContext2D,
  prefix: string,
  value: string,
  x: number,
  y: number,
  w: number,
  h: number,
  fontSize: number,
  fontFamily: string,
  color: string,
  bold: boolean,
  align: 'left' | 'center' | 'right',
  multiline = false,
) {
  const fullText = prefix ? `${prefix}: ${value || '—'}` : value || '—';
  ctx.fillStyle = color;
  ctx.font = `${bold ? 700 : 500} ${fontSize}px ${fontFamily}`;
  const lineH = Math.round(fontSize * 1.28);
  if (multiline) {
    drawWrappedText(ctx, fullText, x, y, w, h, lineH, align, false);
  } else {
    const anchorX = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(fullText, anchorX, y + h / 2, w);
  }
}

// ============================================================================
// MAIN HIGH-RESOLUTION CARD RENDERER (300 DPI EXACT CR80)
// ============================================================================
export interface RenderCardOptions {
  side: IdCardSide;
  orientation: IdCardOrientation;
  fields: IdCardDataFields;
  media: IdCardMediaAssets;
  style: IdCardDesignStyle;
  elements: IdCardElementLayout[];
  showGuides?: boolean;
  selectedKey?: IdCardElementKey | null;
}

export async function renderCardSideToCanvas(
  canvas: HTMLCanvasElement,
  opts: RenderCardOptions,
): Promise<void> {
  const { side, orientation, fields, media, style, elements, showGuides, selectedKey } = opts;
  const dims = getCardDimensions(orientation);
  if (canvas.width !== dims.widthPx || canvas.height !== dims.heightPx) {
    canvas.width = dims.widthPx;
    canvas.height = dims.heightPx;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = dims.widthPx;
  const H = dims.heightPx;
  const fontFam = resolveFontFamily(style.fontFamily);

  // 1. Background
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  if (style.useGradientBg) {
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, style.backgroundColor);
    grad.addColorStop(1, style.backgroundSecondary);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = style.backgroundColor;
  }
  ctx.fillRect(0, 0, W, H);

  // Optional uploaded official background artwork (front / back)
  const bgUrl = side === 'FRONT' ? media.frontBackgroundDataUrl : media.backBackgroundDataUrl;
  if (bgUrl) {
    try {
      const bgImg = await loadImageElement(bgUrl);
      const scale = Math.max(W / bgImg.naturalWidth, H / bgImg.naturalHeight);
      const bw = bgImg.naturalWidth * scale;
      const bh = bgImg.naturalHeight * scale;
      ctx.drawImage(bgImg, (W - bw) / 2, (H - bh) / 2, bw, bh);
    } catch {
      // keep solid/gradient background on load error
    }
  }

  // Structural header/footer bands when not hidden
  if (style.showHeaderBand && !bgUrl) {
    if (side === 'FRONT') {
      const headerH = orientation === 'LANDSCAPE' ? Math.round(H * 0.22) : Math.round(H * 0.145);
      ctx.fillStyle = style.headerColor;
      ctx.fillRect(0, 0, W, headerH);
      ctx.fillStyle = style.accentColor;
      ctx.fillRect(0, headerH - 6, W, 6);
    } else {
      ctx.fillStyle = style.headerColor;
      ctx.fillRect(0, 0, W, Math.round(H * 0.032));
    }
  }
  if (style.showFooterBand && !bgUrl) {
    if (side === 'FRONT') {
      ctx.fillStyle = style.headerColor;
      ctx.fillRect(0, H - 22, W, 22);
      ctx.fillStyle = style.accentColor;
      ctx.fillRect(0, H - 26, W, 4);
    } else {
      const fH = orientation === 'LANDSCAPE' ? Math.round(H * 0.13) : Math.round(H * 0.098);
      ctx.fillStyle = style.headerColor;
      ctx.fillRect(0, H - fH, W, fH);
      ctx.fillStyle = style.accentColor;
      ctx.fillRect(0, H - fH, W, 5);
    }
  }
  ctx.restore();

  // Preload QR once if needed
  const qrPayload = (fields.qrPayload || `${fields.organizationName} | ${fields.holderName} | ${fields.idNumber}`).trim();
  const visibleSideElements = elements.filter((el) => el.side === side && el.visible);
  const needsQr = visibleSideElements.some((el) => el.key === 'qrCode' || el.key === 'backQr');
  const qrDataUrl = needsQr ? await getQrDataUrl(qrPayload, '#0F172A').catch(() => null) : null;

  // 2. Render each layer element
  for (const el of visibleSideElements) {
    const ex = el.x * W;
    const ey = el.y * H;
    const ew = el.w * W;
    const eh = el.h * H;

    ctx.save();
    switch (el.key) {
      case 'orgLogo': {
        if (media.logoDataUrl) {
          try {
            const img = await loadImageElement(media.logoDataUrl);
            ctx.fillStyle = '#FFFFFF';
            drawRoundedRectPath(ctx, ex, ey, ew, eh, 12);
            ctx.fill();
            const ratio = Math.min((ew - 10) / img.naturalWidth, (eh - 10) / img.naturalHeight);
            const dw = img.naturalWidth * ratio;
            const dh = img.naturalHeight * ratio;
            ctx.drawImage(img, ex + (ew - dw) / 2, ey + (eh - dh) / 2, dw, dh);
          } catch {
            // fallback box below
          }
        } else {
          drawRoundedRectPath(ctx, ex, ey, ew, eh, 10);
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.65)';
          ctx.setLineDash([5, 4]);
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${Math.round(Math.min(ew, eh) * 0.2)}px ${fontFam}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('LOGO', ex + ew / 2, ey + eh / 2);
        }
        break;
      }

      case 'photo': {
        ctx.save();
        if (style.photoShape === 'CIRCLE') {
          ctx.beginPath();
          ctx.ellipse(ex + ew / 2, ey + eh / 2, ew / 2, eh / 2, 0, 0, Math.PI * 2);
          ctx.closePath();
        } else if (style.photoShape === 'ROUNDED') {
          drawRoundedRectPath(ctx, ex, ey, ew, eh, 16);
        } else {
          ctx.beginPath();
          ctx.rect(ex, ey, ew, eh);
        }
        ctx.fillStyle = '#F1F5F9';
        ctx.fill();
        ctx.save();
        ctx.clip();
        if (media.photoDataUrl) {
          try {
            const img = await loadImageElement(media.photoDataUrl);
            const baseScale = Math.max(ew / img.naturalWidth, eh / img.naturalHeight);
            const zScale = baseScale * Math.max(1, media.photoZoom || 1);
            const dw = img.naturalWidth * zScale;
            const dh = img.naturalHeight * zScale;
            const dx = ex + (ew - dw) / 2 + (media.photoOffsetX || 0) * ew;
            const dy = ey + (eh - dh) / 2 + (media.photoOffsetY || 0) * eh;
            ctx.drawImage(img, dx, dy, dw, dh);
          } catch {
            // ignore broken img
          }
        } else {
          // Clean neutral portrait silhouette placeholder (non-branded)
          ctx.fillStyle = '#CBD5E1';
          ctx.beginPath();
          ctx.arc(ex + ew / 2, ey + eh * 0.36, Math.min(ew, eh) * 0.19, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(ex + ew / 2, ey + eh * 0.88, ew * 0.36, eh * 0.28, 0, Math.PI, 0, true);
          ctx.fill();
          ctx.fillStyle = '#475569';
          ctx.font = `600 18px ${fontFam}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('PHOTO', ex + ew / 2, ey + eh * 0.62);
        }
        ctx.restore();
        ctx.strokeStyle = style.accentColor;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.restore();
        break;
      }

      case 'orgName':
        drawLabeledField(ctx, '', fields.organizationName, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'cardSubtitle':
        drawLabeledField(ctx, '', fields.cardSubtitle, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'holderName':
        drawLabeledField(ctx, '', fields.holderName, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'designation':
        drawLabeledField(ctx, '', fields.designation, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'idNumber':
        drawLabeledField(ctx, 'ID No', fields.idNumber, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'fatherName':
        drawLabeledField(ctx, "S/D/O", fields.fatherName, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'dob':
        drawLabeledField(ctx, 'DOB', fields.dob, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'validity':
        drawLabeledField(ctx, 'Valid', fields.validity, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'mobile':
        drawLabeledField(ctx, 'Mob', fields.mobile, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
      case 'address':
        drawLabeledField(ctx, 'Addr', fields.address, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, true);
        break;

      case 'qrCode':
      case 'backQr': {
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRectPath(ctx, ex, ey, ew, eh, 10);
        ctx.fill();
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 2;
        ctx.stroke();
        if (qrDataUrl) {
          try {
            const qrImg = await loadImageElement(qrDataUrl);
            const size = Math.min(ew, eh) - 12;
            ctx.drawImage(qrImg, ex + (ew - size) / 2, ey + (eh - size) / 2, size, size);
          } catch {
            // fallback
          }
        }
        break;
      }

      case 'barcode': {
        drawCode128B(ctx, fields.barcodeValue || fields.idNumber || 'ID0001', ex, ey, ew, eh, '#0F172A');
        break;
      }

      case 'signature':
      case 'backSignature': {
        if (media.signatureDataUrl) {
          try {
            const sImg = await loadImageElement(media.signatureDataUrl);
            const labelH = 22;
            const ratio = Math.min((ew - 8) / sImg.naturalWidth, (eh - labelH - 4) / sImg.naturalHeight);
            const dw = sImg.naturalWidth * ratio;
            const dh = sImg.naturalHeight * ratio;
            ctx.drawImage(sImg, ex + (ew - dw) / 2, ey + (eh - labelH - dh) / 2, dw, dh);
          } catch {
            // ignore
          }
        } else {
          ctx.strokeStyle = '#94A3B8';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(ex + 8, ey + eh - 26);
          ctx.lineTo(ex + ew - 8, ey + eh - 26);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.fillStyle = el.color;
        ctx.font = `600 ${el.fontSize}px ${fontFam}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(fields.signatureLabel || 'Authorized Signatory', ex + ew / 2, ey + eh - 2, ew);
        break;
      }

      case 'stamp': {
        if (media.stampDataUrl) {
          try {
            const stImg = await loadImageElement(media.stampDataUrl);
            const ratio = Math.min((ew - 8) / stImg.naturalWidth, (eh - 8) / stImg.naturalHeight);
            const dw = stImg.naturalWidth * ratio;
            const dh = stImg.naturalHeight * ratio;
            ctx.drawImage(stImg, ex + (ew - dw) / 2, ey + (eh - dh) / 2, dw, dh);
          } catch {
            // ignore
          }
        } else {
          const cx = ex + ew / 2;
          const cy = ey + eh / 2;
          const r = Math.min(ew, eh) * 0.42;
          ctx.strokeStyle = '#94A3B8';
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#64748B';
          ctx.font = `600 ${Math.max(12, el.fontSize)}px ${fontFam}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(fields.stampLabel || 'STAMP', cx, cy, r * 1.8);
        }
        break;
      }

      case 'backHeading':
        drawLabeledField(ctx, '', fields.backHeading, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;

      case 'backTerms':
        ctx.fillStyle = el.color;
        ctx.font = `500 ${el.fontSize}px ${fontFam}`;
        drawWrappedText(ctx, fields.backTerms, ex, ey, ew, eh, Math.round(el.fontSize * 1.42), el.align, false);
        break;

      case 'backContact':
        drawLabeledField(ctx, '', fields.backContact, ex, ey, ew, eh, el.fontSize, fontFam, el.color, el.bold, el.align, false);
        break;
    }
    ctx.restore();
  }

  // 3. Outer border
  if (style.showBorder) {
    ctx.save();
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, H - 4);
    ctx.restore();
  }

  // 4. Explicit SAMPLE watermark (mandatory on restricted templates unless attested)
  if (style.isSample && (style.watermarkText || 'SAMPLE').trim()) {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-0.42);
    ctx.fillStyle = 'rgba(220, 38, 38, 0.22)';
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.35)';
    ctx.lineWidth = 2;
    const wFont = Math.round(Math.min(W, H) * 0.115);
    ctx.font = `800 ${wFont}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = (style.watermarkText || 'SAMPLE').trim().toUpperCase();
    ctx.fillText(label, 0, 0);
    ctx.strokeText(label, 0, 0);
    ctx.restore();
  }

  // 5. Interactive editor guides (never drawn on exported JPG/PDF)
  if (showGuides) {
    ctx.save();
    // Safe print margin dashed box (~3mm inset)
    const m = Math.round((3 / dims.widthMm) * W);
    ctx.strokeStyle = 'rgba(30, 58, 138, 0.28)';
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(m, m, W - m * 2, H - m * 2);
    ctx.setLineDash([]);

    if (selectedKey) {
      const sel = visibleSideElements.find((e) => e.key === selectedKey);
      if (sel) {
        ctx.strokeStyle = '#FF6B00';
        ctx.lineWidth = 3;
        ctx.strokeRect(sel.x * W, sel.y * H, sel.w * W, sel.h * H);
      }
    }
    ctx.restore();
  }
}

// ============================================================================
// 300 DPI EXPORTS (JPG, ZIP, CR80 PDF, EPSON L8050 TRAY PDF, BATCH A4 SHEET)
// ============================================================================
export async function canvasToJpgBytes300Dpi(canvas: HTMLCanvasElement, quality = 0.98): Promise<Uint8Array> {
  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode JPG'))),
      'image/jpeg',
      Math.max(0.85, Math.min(1, quality)),
    );
  });
  const raw = new Uint8Array(await blob.arrayBuffer());
  return injectJpegDpiMetadata(raw, CR80_DPI);
}

export async function renderSideJpgBytes(opts: Omit<RenderCardOptions, 'showGuides' | 'selectedKey'>): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  await renderCardSideToCanvas(canvas, { ...opts, showGuides: false, selectedKey: null });
  return canvasToJpgBytes300Dpi(canvas, 0.98);
}

export async function generateSingleCardPdfBytes(
  frontJpgBytes: Uint8Array,
  backJpgBytes: Uint8Array,
  orientation: IdCardOrientation,
): Promise<Uint8Array> {
  const dims = getCardDimensions(orientation);
  const pdf = await PDFDocument.create();
  pdf.setTitle('AVIRAJ Counter - CR80 ID Card (Front & Back)');
  pdf.setCreator('AVIRAJ Counter Universal ID Card Studio');

  const frontImg = await pdf.embedJpg(frontJpgBytes);
  const p1 = pdf.addPage([dims.widthPt, dims.heightPt]);
  p1.drawImage(frontImg, { x: 0, y: 0, width: dims.widthPt, height: dims.heightPt });

  const backImg = await pdf.embedJpg(backJpgBytes);
  const p2 = pdf.addPage([dims.widthPt, dims.heightPt]);
  p2.drawImage(backImg, { x: 0, y: 0, width: dims.widthPt, height: dims.heightPt });

  return pdf.save();
}

/**
 * Produces a 1-page exact 86×54 mm Landscape PDF for the physical Epson L8050 ID Card Tray.
 * Portrait cards (54×86 mm) are rotated 90° clockwise with zero clipping or aspect distortion.
 */
export async function generateEpsonTrayCardPdfBytes(
  sideJpgBytes: Uint8Array,
  orientation: IdCardOrientation,
): Promise<Uint8Array> {
  const trayW = CR80_MM.width * MM_TO_PT;
  const trayH = CR80_MM.height * MM_TO_PT;
  const pdf = await PDFDocument.create();
  pdf.setTitle('Epson L8050 PVC ID Card Tray Output (86x54mm)');
  const img = await pdf.embedJpg(sideJpgBytes);
  const page = pdf.addPage([trayW, trayH]);

  if (orientation === 'LANDSCAPE') {
    page.drawImage(img, { x: 0, y: 0, width: trayW, height: trayH });
  } else {
    // Rotate 54×86 portrait artwork 90° clockwise onto 86×54 tray
    page.drawImage(img, {
      x: 0,
      y: trayH,
      width: trayH,
      height: trayW,
      rotate: degrees(-90),
    });
  }
  return pdf.save();
}

export async function generateBothJpgZipBytes(
  frontJpgBytes: Uint8Array,
  backJpgBytes: Uint8Array,
  baseFilename = 'id_card',
): Promise<Uint8Array> {
  const safe = sanitizeFilename(baseFilename);
  return createStoredZipBytes([
    { filename: `${safe}_FRONT_300DPI.jpg`, bytes: frontJpgBytes },
    { filename: `${safe}_BACK_300DPI.jpg`, bytes: backJpgBytes },
  ]);
}

export async function generateBatchZipBytes(
  cards: Array<{ label: string; frontJpg: Uint8Array; backJpg: Uint8Array }>,
): Promise<Uint8Array> {
  const entries: Array<{ filename: string; bytes: Uint8Array }> = [];
  cards.forEach((c, idx) => {
    const safe = `${String(idx + 1).padStart(2, '0')}_${sanitizeFilename(c.label)}`;
    entries.push({ filename: `${safe}_FRONT_300DPI.jpg`, bytes: c.frontJpg });
    entries.push({ filename: `${safe}_BACK_300DPI.jpg`, bytes: c.backJpg });
  });
  return createStoredZipBytes(entries);
}

/**
 * Generates a print-ready Batch PDF either as individual CR80 pages (for Epson L8050)
 * OR arranged neatly on A4 sheets (210 × 297 mm) with exact CR80 dimensions (for cutter / lamination).
 */
export async function generateBatchPdfBytes(
  cards: Array<{ frontJpg: Uint8Array; backJpg: Uint8Array }>,
  orientation: IdCardOrientation,
  mode: 'CR80_PAGES' | 'A4_SHEET',
): Promise<Uint8Array> {
  const dims = getCardDimensions(orientation);
  const pdf = await PDFDocument.create();
  pdf.setTitle('AVIRAJ Counter - Batch ID Cards');

  if (mode === 'CR80_PAGES') {
    for (const c of cards) {
      const f = await pdf.embedJpg(c.frontJpg);
      const p1 = pdf.addPage([dims.widthPt, dims.heightPt]);
      p1.drawImage(f, { x: 0, y: 0, width: dims.widthPt, height: dims.heightPt });

      const b = await pdf.embedJpg(c.backJpg);
      const p2 = pdf.addPage([dims.widthPt, dims.heightPt]);
      p2.drawImage(b, { x: 0, y: 0, width: dims.widthPt, height: dims.heightPt });
    }
    return pdf.save();
  }

  // A4 cut-sheet (210 x 297 mm): pair Front & Back side by side per row where they fit
  const a4W = 210 * MM_TO_PT;
  const a4H = 297 * MM_TO_PT;
  const gap = 5 * MM_TO_PT;
  const cols = orientation === 'LANDSCAPE' ? 2 : 3;
  const rows = orientation === 'LANDSCAPE' ? 4 : 3;
  const perSheet = orientation === 'LANDSCAPE' ? 4 : 4; // Front+Back pairs or separate sheets

  const cardW = dims.widthPt;
  const cardH = dims.heightPt;

  if (orientation === 'LANDSCAPE') {
    // Each row holds [Front | Back] so operator can fold or trim easily
    for (let i = 0; i < cards.length; i += perSheet) {
      const chunk = cards.slice(i, i + perSheet);
      const page = pdf.addPage([a4W, a4H]);
      const totalGridW = 2 * cardW + gap;
      const startX = (a4W - totalGridW) / 2;
      const totalGridH = rows * cardH + (rows - 1) * gap;
      const topY = a4H - (a4H - totalGridH) / 2;

      for (let r = 0; r < chunk.length; r++) {
        const y = topY - (r + 1) * cardH - r * gap;
        const f = await pdf.embedJpg(chunk[r].frontJpg);
        const b = await pdf.embedJpg(chunk[r].backJpg);
        page.drawImage(f, { x: startX, y, width: cardW, height: cardH });
        page.drawImage(b, { x: startX + cardW + gap, y, width: cardW, height: cardH });
      }
    }
  } else {
    // Portrait cards: 3 per row (Front sheet, then mirrored Back sheet)
    const perSide = cols * rows;
    for (let i = 0; i < cards.length; i += perSide) {
      const chunk = cards.slice(i, i + perSide);
      const totalGridW = cols * cardW + (cols - 1) * gap;
      const startX = (a4W - totalGridW) / 2;
      const totalGridH = rows * cardH + (rows - 1) * gap;
      const topY = a4H - (a4H - totalGridH) / 2;

      const frontPage = pdf.addPage([a4W, a4H]);
      for (let j = 0; j < chunk.length; j++) {
        const cIdx = j % cols;
        const rIdx = Math.floor(j / cols);
        const x = startX + cIdx * (cardW + gap);
        const y = topY - (rIdx + 1) * cardH - rIdx * gap;
        const f = await pdf.embedJpg(chunk[j].frontJpg);
        frontPage.drawImage(f, { x, y, width: cardW, height: cardH });
      }

      const backPage = pdf.addPage([a4W, a4H]);
      for (let j = 0; j < chunk.length; j++) {
        const cIdx = cols - 1 - (j % cols); // mirror column for duplex flip
        const rIdx = Math.floor(j / cols);
        const x = startX + cIdx * (cardW + gap);
        const y = topY - (rIdx + 1) * cardH - rIdx * gap;
        const b = await pdf.embedJpg(chunk[j].backJpg);
        backPage.drawImage(b, { x, y, width: cardW, height: cardH });
      }
    }
  }

  return pdf.save();
}

export function sanitizeFilename(raw: string): string {
  return (raw || 'id_card')
    .replace(/[^\w\-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'id_card';
}

export function parseBatchCsvText(csv: string): IdCardBatchRecord[] {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const firstCols = splitLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const hasHeader = firstCols.some((h) => ['name', 'holdername', 'idnumber', 'mobile', 'designation'].includes(h));
  const dataLines = hasHeader ? lines.slice(1) : lines;

  return dataLines.map((line, idx) => {
    const c = splitLine(line);
    const idNumber = c[4] || `BATCH-${String(idx + 1).padStart(3, '0')}`;
    const holderName = c[0] || `Card Holder ${idx + 1}`;
    return {
      id: `batch-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      holderName,
      fatherName: c[1] || '',
      dob: c[2] || '',
      designation: c[3] || '',
      idNumber,
      mobile: c[5] || '',
      validity: c[6] || '',
      address: c[7] || '',
      qrPayload: c[8] || `${holderName} | ${idNumber}`,
      barcodeValue: idNumber.replace(/[^\x20-\x7E]/g, '').slice(0, 24) || `ID${idx + 1}`,
      photoDataUrl: null,
    };
  });
}

export function triggerBlobDownload(bytes: Uint8Array, mime: string, filename: string) {
  const safeCopy = new Uint8Array(bytes.byteLength);
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
