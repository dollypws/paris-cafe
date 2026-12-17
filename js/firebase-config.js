import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBQGQ6sfGhtWbzohiDF2QonEmfkwFnZchQ",
  authDomain: "maison-eclair.firebaseapp.com",
  projectId: "maison-eclair",
  storageBucket: "maison-eclair.firebasestorage.app",
  messagingSenderId: "369490014902",
  appId: "1:369490014902:web:980500e891f1fa85cb6c17",
  measurementId: "G-JH6LLKD1J8"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);
