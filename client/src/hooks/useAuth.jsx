import { useState, useEffect, useCallback, createContext, useContext } from 'react'
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth'
import { auth, googleProvider } from '@/config/firebase'
import { getOrCreateProfile, seedTopics, subscribeProfile } from '@/services/firestoreService'

const SESSION_KEY = 'placement_tracker_session'
const PROFILE_KEY = 'placement_tracker_profile'
const ROLE_KEY = 'placify_active_role'

export function mapAuthError(err) {
  const code = err?.code || ''
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in was cancelled before completion. Click Sign In to try again.'
    case 'auth/cancelled-popup-request':
      return 'Sign-in request was cancelled. Please try again.'
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Please allow popups and try again.'
    case 'auth/network-request-failed':
      return 'Network error during sign-in. Check your connection and try again.'
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact an administrator for assistance.'
    case 'auth/user-token-expired':
    case 'auth/id-token-revoked':
      return 'Your session expired or was revoked. Please sign in again.'
    default:
      return err?.message || 'Authentication failed. Please try again.'
  }
}

function clearAuthStorage() {
  try {
    localStorage.removeItem(SESSION_KEY)
    localStorage.removeItem(PROFILE_KEY)
    localStorage.removeItem(ROLE_KEY)
  } catch {}
}

const AuthContext = createContext({
  user: null,
  profile: null,
  loading: true,
  authError: null,
  clearAuthError: () => {},
  signInWithGoogle: async () => {},
  signOut: async () => {},
})

export function AuthProvider({ children }) {
  // Initialize state from localStorage cache for instant load persistence
  const [user, setUser] = useState(() => {
    try {
      const cached = localStorage.getItem('placement_tracker_session')
      return cached ? JSON.parse(cached) : null
    } catch {
      return null
    }
  })
  const [profile, setProfile] = useState(() => {
    try {
      const cached = localStorage.getItem('placement_tracker_profile')
      return cached ? JSON.parse(cached) : null
    } catch {
      return null
    }
  })
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState(null)

  const clearAuthError = useCallback(() => setAuthError(null), [])

  const signOut = useCallback(async (reason = null) => {
    try {
      await firebaseSignOut(auth)
    } catch {}
    setUser(null)
    setProfile(null)
    setAuthError(typeof reason === 'string' ? reason : null)
    clearAuthStorage()
  }, [])

  useEffect(() => {
    let isMounted = true
    let profileUnsub = null

    // Failsafe timer to never leave user stuck on loading screen
    const safetyTimer = setTimeout(() => {
      if (isMounted) setLoading(false)
    }, 4000)

    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      if (profileUnsub) {
        profileUnsub()
        profileUnsub = null
      }

      try {
        if (firebaseUser) {
          const sessionObj = {
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            displayName: firebaseUser.displayName || 'User',
            photoURL: firebaseUser.photoURL || '',
          }
          if (isMounted) {
            setUser(sessionObj)
            setAuthError(null)
          }
          try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(sessionObj))
          } catch {}

          try {
            const profilePromise = getOrCreateProfile(firebaseUser)
            const timeoutPromise = new Promise((_, reject) =>
              setTimeout(() => reject(new Error('Profile timeout')), 4000)
            )
            const p = await Promise.race([profilePromise, timeoutPromise])
            if (isMounted) setProfile(p)
            try {
              localStorage.setItem(PROFILE_KEY, JSON.stringify(p))
            } catch {}

            if (!p?.onboardingComplete) {
              seedTopics(firebaseUser.uid).catch(console.warn)
            }

            // Keep profile (including isBlocked & role) synced in real time
            profileUnsub = subscribeProfile(firebaseUser.uid, (liveProfile) => {
              if (!isMounted || !liveProfile || Object.keys(liveProfile).length === 0) return
              setProfile(liveProfile)
              try {
                localStorage.setItem(PROFILE_KEY, JSON.stringify(liveProfile))
              } catch {}
            })
          } catch (profileErr) {
            console.warn('Profile fetch timed out or failed:', profileErr)
            if (isMounted) {
              let cachedForSameUser = null
              try {
                const cachedSession = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')
                const cachedProfile = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null')
                if (cachedSession?.uid === firebaseUser.uid && cachedProfile) {
                  cachedForSameUser = cachedProfile
                }
              } catch {}

              if (profileErr?.message === 'Profile timeout' && cachedForSameUser) {
                setProfile(cachedForSameUser)
              } else {
                setProfile(null)
                setAuthError(
                  profileErr?.message || 'Failed to load your profile. Please try signing out and back in.'
                )
              }
            }
          }
        } else {
          if (isMounted) {
            setUser(null)
            setProfile(null)
          }
          clearAuthStorage()
        }
      } finally {
        clearTimeout(safetyTimer)
        if (isMounted) setLoading(false)
      }
    })

    const handleSessionExpired = (event) => {
      const message = event?.detail?.message || 'Your session expired or was revoked. Please sign in again.'
      signOut(message)
    }
    window.addEventListener('placify-auth-expired', handleSessionExpired)

    return () => {
      isMounted = false
      clearTimeout(safetyTimer)
      if (profileUnsub) profileUnsub()
      unsub()
      window.removeEventListener('placify-auth-expired', handleSessionExpired)
    }
  }, [signOut])

  const signInWithGoogle = async () => {
    setAuthError(null)
    try {
      const result = await signInWithPopup(auth, googleProvider)
      if (result?.user) {
        const sessionObj = {
          uid: result.user.uid,
          email: result.user.email,
          displayName: result.user.displayName || 'User',
          photoURL: result.user.photoURL || '',
        }
        setUser(sessionObj)
        try {
          localStorage.setItem(SESSION_KEY, JSON.stringify(sessionObj))
        } catch {}
        return sessionObj
      }
      return null
    } catch (err) {
      console.error('Google Sign-In Error:', err)
      if (!auth.currentUser) {
        setUser(null)
        setProfile(null)
        clearAuthStorage()
      }
      setAuthError(mapAuthError(err))
      return null
    }
  }

  const loginAsDemo = (role = 'teacher') => {
    let sessionObj = {
      uid: 'demo_teacher_arvind',
      email: 'arvind.sharma@placify.edu',
      displayName: 'Dr. Arvind Sharma (Faculty)',
      photoURL: '',
    }
    let profileObj = {
      displayName: 'Dr. Arvind Sharma',
      email: 'arvind.sharma@placify.edu',
      role: 'teacher',
      department: 'Computer Science & Engineering',
      teacherId: 'TEACHER2026',
      verifiedTeacher: true,
      onboardingComplete: true
    }

    if (role === 'student') {
      sessionObj = {
        uid: 'demo_student_rahul',
        email: 'rahul.verma@student.placify.edu',
        displayName: 'Rahul Verma (Student)',
        photoURL: '',
      }
      profileObj = {
        displayName: 'Rahul Verma',
        email: 'rahul.verma@student.placify.edu',
        role: 'student',
        rollNumber: '22CS104',
        onboardingComplete: true
      }
    } else if (role === 'phd') {
      sessionObj = {
        uid: 'demo_phd_maya',
        email: 'maya.sen@phd.placify.edu',
        displayName: 'Dr. Maya Sen (PhD Scholar)',
        photoURL: '',
      }
      profileObj = {
        displayName: 'Dr. Maya Sen',
        email: 'maya.sen@phd.placify.edu',
        role: 'phd',
        department: 'AI & Neural Systems Lab',
        onboardingComplete: true
      }
    } else if (role === 'admin') {
      sessionObj = {
        uid: 'demo_admin_jalaj',
        email: 'jalajgupta550@gmail.com',
        displayName: 'Jalaj Gupta (Super Admin)',
        photoURL: '',
      }
      profileObj = {
        displayName: 'Jalaj Gupta',
        email: 'jalajgupta550@gmail.com',
        role: 'admin',
        department: 'Computer Science & Engineering',
        onboardingComplete: true
      }
    }

    setUser(sessionObj)
    setProfile(profileObj)
    setLoading(false)
    try {
      localStorage.setItem('placement_tracker_session', JSON.stringify(sessionObj))
      localStorage.setItem('placement_tracker_profile', JSON.stringify(profileObj))
      localStorage.setItem('placify_active_role', role)
    } catch {}
    window.dispatchEvent(new Event('placify-role-change'))
  }

  return (
    <AuthContext.Provider value={{ user, profile, loading, authError, clearAuthError, signInWithGoogle, loginAsDemo, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
