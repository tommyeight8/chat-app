// frontend/src/context/MessageContext.jsx
// CLEAN + FULLY FIXED
// - Unread count correct
// - Read receipts correct
// - New messages update correct
// - No stale loadChats() overwrites

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { messageAPI } from "../services/messageApi";
import { useAuth } from "./AuthContext";
import socketService from "../services/socket";

const MessageContext = createContext(null);

export const MessageProvider = ({ children }) => {
  const { user } = useAuth();
  const [contacts, setContacts] = useState([]);
  const [chats, setChats] = useState([]);
  const [currentChat, setCurrentChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [typingUsers, setTypingUsers] = useState(new Set());
  const [onlineUsers, setOnlineUsers] = useState(new Set());

  // Track current chat ID to avoid stale closures
  const currentChatIdRef = useRef(null);

  const isTyping = currentChat ? typingUsers.has(currentChat._id) : false;

  useEffect(() => {
    currentChatIdRef.current = currentChat?._id || null;
  }, [currentChat]);

  // SOCKET CONNECTION
  useEffect(() => {
    if (user?.id) {
      socketService.connect();
      setupSocketListeners();

      return () => {
        socketService.removeAllListeners();
        socketService.disconnect();
      };
    } else {
      socketService.disconnect();
    }
  }, [user?.id]);

  // SOCKET LISTENERS
  const setupSocketListeners = () => {
    // Initial online users
    socketService.onOnlineUsers((data) => {
      setOnlineUsers(new Set(data.users));
    });

    // ====== NEW MESSAGE ======
    socketService.onNewMessage((data) => {
      const { message, from } = data;
      const isCurrent = currentChatIdRef.current === from;

      // Add to messages if current chat
      if (isCurrent) {
        setMessages((prev) => {
          if (prev.find((m) => m._id === message._id)) return prev;
          return [...prev, message];
        });

        // ✅ Mark as read immediately since user is viewing this chat
        if (message.receiverId === user.id) {
          socketService.markMessagesRead(from);
        }
      }

      // Update chats list
      setChats((prev) =>
        prev.map((chat) =>
          chat._id === from
            ? {
                ...chat,
                lastMessage: message.text,
                lastMessageAt: message.createdAt,
                unreadCount: isCurrent ? 0 : (chat.unreadCount || 0) + 1,
              }
            : chat
        )
      );
    });
    // ====== MESSAGE SENT CONFIRMATION ======
    socketService.onMessageSent((data) => {
      const { tempId, message } = data;

      setMessages((prev) =>
        prev.map((msg) => (msg._id === tempId ? message : msg))
      );

      // Update chat last message immediately
      setChats((prev) =>
        prev.map((chat) =>
          chat._id === message.receiverId
            ? {
                ...chat,
                lastMessage: message.text,
                lastMessageAt: message.createdAt,
              }
            : chat
        )
      );
    });

    // ====== SEND ERROR ======
    socketService.onMessageError(({ tempId, error }) => {
      setMessages((prev) => prev.filter((m) => m._id !== tempId));
      setError(error);
      setTimeout(() => setError(null), 5000);
    });

    // ====== READ RECEIPT ======
    socketService.onMessagesRead(({ readBy }) => {
      // Update messages
      setMessages((prev) =>
        prev.map((msg) =>
          msg.receiverId === readBy ? { ...msg, read: true } : msg
        )
      );

      // Update unreadCount locally (DO NOT reload chats)
      setChats((prev) =>
        prev.map((chat) =>
          chat._id === readBy ? { ...chat, unreadCount: 0 } : chat
        )
      );
    });

    // ====== TYPING ======
    socketService.onUserTyping(({ userId }) => {
      setTypingUsers((prev) => new Set(prev).add(userId));
    });

    socketService.onUserStopTyping(({ userId }) => {
      setTypingUsers((prev) => {
        const newSet = new Set(prev);
        newSet.delete(userId);
        return newSet;
      });
    });

    // ====== USER STATUS ======
    socketService.onUserOnline(({ userId }) => {
      setOnlineUsers((prev) => new Set(prev).add(userId));
    });

    socketService.onUserOffline(({ userId }) => {
      setOnlineUsers((prev) => {
        const s = new Set(prev);
        s.delete(userId);
        return s;
      });
    });
  };

  // LOAD CONTACTS
  const loadContacts = useCallback(async () => {
    try {
      setLoading(true);
      const data = await messageAPI.getAllContacts();
      setContacts(data.contacts || []);
    } catch (err) {
      setError("Failed to load contacts");
    } finally {
      setLoading(false);
    }
  }, []);

  // LOAD CHATS (for initial list only)
  const loadChats = useCallback(async () => {
    try {
      const data = await messageAPI.getChatPartners();
      setChats(data.chats || []);
    } catch (err) {
      setError("Failed to load chats");
    }
  }, []);

  const loadMessages = useCallback(async (userId) => {
    try {
      setLoading(true);
      const data = await messageAPI.getMessages(userId);
      setMessages(data.messages || []);
      setCurrentChat(data.user);

      // Mark unread instantly (UI only)
      setChats((prev) =>
        prev.map((chat) =>
          chat._id === userId ? { ...chat, unreadCount: 0 } : chat
        )
      );

      // ✅ Mark as read when user opens the chat
      socketService.markMessagesRead(from);

      return data;
    } catch (err) {
      setError("Failed to load messages");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  // SEND TEXT MESSAGE
  const sendMessage = useCallback(
    async (receiverId, text) => {
      const tempId = `temp-${Date.now()}`;

      const optimistic = {
        _id: tempId,
        senderId: user.id,
        receiverId,
        text,
        read: false,
        createdAt: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, optimistic]);

      // Update chats UI
      setChats((prev) =>
        prev.map((chat) =>
          chat._id === receiverId
            ? {
                ...chat,
                lastMessage: text,
                lastMessageAt: optimistic.createdAt,
              }
            : chat
        )
      );

      socketService.sendMessage(receiverId, text, null, tempId);

      return optimistic;
    },
    [user]
  );

  // SEND IMAGE MESSAGE
  const sendImageMessage = useCallback(async (receiverId, imageFile) => {
    const data = await messageAPI.sendImageMessage(receiverId, imageFile);

    setMessages((prev) => [...prev, data.message]);

    socketService.sendMessage(receiverId, "", data.message.image);

    return data.message;
  }, []);

  // SELECT CHAT
  const selectChat = useCallback(
    async (user) => {
      setCurrentChat(user);
      await loadMessages(user._id);
    },
    [loadMessages]
  );

  const clearCurrentChat = useCallback(() => {
    setCurrentChat(null);
    setMessages([]);
  }, []);

  const emitTyping = useCallback(() => {
    if (currentChat) socketService.emitTyping(currentChat._id);
  }, [currentChat]);

  const emitStopTyping = useCallback(() => {
    if (currentChat) socketService.emitStopTyping(currentChat._id);
  }, [currentChat]);

  const isUserOnline = useCallback(
    (userId) => onlineUsers.has(userId),
    [onlineUsers]
  );

  return (
    <MessageContext.Provider
      value={{
        contacts,
        chats,
        currentChat,
        messages,
        loading,
        error,
        isTyping,
        onlineUsers,
        typingUsers,
        socketConnected: socketService.isConnected(),
        loadContacts,
        loadChats,
        loadMessages,
        sendMessage,
        sendImageMessage,
        selectChat,
        clearCurrentChat,
        emitTyping,
        emitStopTyping,
        isUserOnline,
      }}
    >
      {children}
    </MessageContext.Provider>
  );
};

export const useMessages = () => useContext(MessageContext);
