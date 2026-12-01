// Public door of the identity module. Other modules import only from here (rule 3), never repo.ts.
export type {
  Actor, AdminIn, By, CaptureIn, FlagHistory, GrantedConsentRef, IdentityPort, Placement, Reason, RoleInfo, Scope, ScopeIn, ScopeKind,
  StaffIn, StaffRow, Target,
} from './types';
export {
  ALL_PERMISSION_KEYS, apiRoleOf, authorize, auditRole, canReopen, isPermissionKey, ADMIN_PERMISSION, REOPEN_PERMISSION, STAFF_PERMISSION, scopeKindFor, SEED_PERMISSIONS,
  consentStatus, toGrantedRef, type AuthDecision,
} from './rules';
export { roleVersionInForce } from './roleversion';
export { loadActor, postBranch, staffInScope, staffPlaces, staffPlacement, supervisorFlagHistory } from './repo';
export { authenticate, mintSession, revokeSessions, signOut, type Minted } from './session';
export {
  identityPort, createStaff, moveStaff, setOnboardingProgress, captureConsent, consentGranted, grantRole,
  createRoleVersion, seedBaseRoles, bootstrapFirstOwner, draftNotice, approveNotice, getLiveNotice, publishNoticeSet, noticeSetStatus, liveNoticeFor, setPreferredLanguage,
  type NoticeSetIn, type NoticeSetStatus,
  correctPhone, setSupervisorFlag, updateEmployment, changeStaffState, createAdmin, setAdminRole, setAdminScope, endAdmin, resetWebSignIn, unlockWebSignIn,
  consumeSignInLink, signInWeb, issuePhoneActivation, resetDevice, activatePhone, unlockPhone,
  type ActivateIn, type Activated, type ActivationResult, type SignedIn, type EmploymentIn,
} from './service';
export {
  getNotice, postConsent, postStaffRole, postAdmin, putAdminRole, putAdminScope, postAdminEnd, postWebSignInReset, postWebSignInUnlock,
  postSetPassword, postWebSignIn, patchStaffPhone, putSupervisorFlag, getSupervisorFlagHistory, getStaffPlacement,
  postActivate, postPhoneUnlock, postSignOut, postPinReset, postDeviceReset, type Deps as IdentityRouteDeps, type Res as IdentityRes,
} from './routes';
export { NOTICE_LANGS, NEEDS_NATIVE_REVIEW, ALL_PURPOSES, noticeText, noticeSet, type NoticeLang, type NoticeText } from './notice-text';
