// Public door of the config module. Other modules import from here, never service.ts (rule 3).
export {
  createBranch, createOrg, createPost, createRegion, createSchedule, decideProposedSetting, NOT_BUILT_KEYS, RETENTION_KEY, putSetting, setScheduleState, soleOrg, supersedeSchedule, updateBranch, updatePost,
  updateRegion, VENDOR_ONLY_KEYS, ALL_SETTING_KEYS, BLOCKS, OPTIONAL_OFF, OWNER_DECISION, settingNeed,
} from './service';
export type { SettingNeed, BranchIn, By, Fail, PostIn, RegionIn, ScheduleIn, SettingIn } from './service';
