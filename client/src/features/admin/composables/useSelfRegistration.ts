import { useBooleanAppSetting, type BooleanAppSettingError } from './useBooleanAppSetting'

const SETTING_KEY = 'allow_registration'

export type SelfRegistrationError = BooleanAppSettingError

export function useSelfRegistration() {
  const { enabled: allowRegistration, loading, saving, error, load, set } = useBooleanAppSetting(SETTING_KEY)

  return { allowRegistration, loading, saving, error, load, setAllowRegistration: set }
}
