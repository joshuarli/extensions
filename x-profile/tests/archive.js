(() => {
  const posts = [...document.querySelectorAll("article")];
  const media = [...document.querySelectorAll("img,video,a")];
  return {
    count: posts.length,
    unique: new Set(posts.map(post => post.id)).size,
    footer: document.querySelector("footer")?.textContent,
    scripts: document.scripts.length,
    external: media.filter(node => !/^media\/[a-f0-9]{64}\.(jpg|png|webp|mp4)$/.test(node.getAttribute("src") ?? node.getAttribute("href"))).length,
    loaded: document.querySelector("img")?.naturalWidth
  };
})()
