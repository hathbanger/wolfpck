import { createContext, useContext } from 'react'

export const CouncilReadOnly = createContext(false)
export const useCouncilReadOnly = () => useContext(CouncilReadOnly)
