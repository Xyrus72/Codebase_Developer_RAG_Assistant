// Browser front end for Bookshelf. Talks to the JSON API in bookshelf/api.py.

const API_BASE = "/";
let sessionToken = null;

async function login(email, password) {
  const res = await fetch(API_BASE + "login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error("Login failed");
  sessionToken = (await res.json()).token;
  return sessionToken;
}

async function fetchBooks(query) {
  const res = await fetch(API_BASE + "books?q=" + encodeURIComponent(query));
  const data = await res.json();
  return data.books;
}

function renderBookList(container, books) {
  container.innerHTML = "";
  for (const book of books) {
    const li = document.createElement("li");
    li.textContent = `${book.title} by ${book.author}`;
    if (!book.available) li.classList.add("on-loan");
    container.appendChild(li);
  }
}

const borrowBook = async (bookId) => {
  const res = await fetch(API_BASE + "loans", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + sessionToken,
    },
    body: JSON.stringify({ book_id: bookId }),
  });
  if (res.status === 422) alert("You already have the maximum number of loans.");
  return res.json();
};

document.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("#search");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const books = await fetchBooks(form.q.value);
    renderBookList(document.querySelector("#results"), books);
  });
});
