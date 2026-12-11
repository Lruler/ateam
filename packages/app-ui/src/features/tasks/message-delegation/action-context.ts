import { createContext, useContext } from "react";
import type { MessageDto } from "@silverhand/shared";

/** Only an active, mutable group provides this action. Export and read-only surfaces omit it. */
export const MessageDelegationContext = createContext<((message: MessageDto) => void) | null>(null);
export const useMessageDelegation = () => useContext(MessageDelegationContext);
export const LeadCollaborationContext = createContext<((message: MessageDto) => void) | null>(null);
export const useOpenLeadCollaboration = () => useContext(LeadCollaborationContext);
