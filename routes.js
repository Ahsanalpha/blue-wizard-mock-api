const http = require("http");

const routesHandler = (req, res) => {
  const url = req.url;
  const method = req.method;

  if (req.url === "/" && req.method === "GET") {
    res.setHeader("Content-Type", "text/html");
    res.write("<html>");
    res.write("<head><title>My First Page</title></head>");
    res.write("<body><h1>Hello from my Node.js Server!</h1></body>");
    res.write("</html>");
    return res.end();
  }
};

module.exports = routesHandler;