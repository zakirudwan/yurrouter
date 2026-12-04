# Contributing to YurRouter

Thanks for helping improve YurRouter. Contributions of code, documentation,
translations, and bug reports are welcome.

## Report bugs and request features

- Bugs: open a [GitHub Issue](https://github.com/zakirudwan/yurrouter/issues)
  with steps to reproduce and relevant error logs.
- Feature requests: open a
  [GitHub Discussion](https://github.com/zakirudwan/yurrouter/discussions)
  describing the use case and expected benefit.

## Submit code

```bash
# Fork the repository on GitHub, then clone your fork
git clone https://github.com/YOUR_USERNAME/yurrouter.git
cd yurrouter

# Create a branch for your change
git checkout -b feature/your-feature

# Install dependencies and start the dev server (port 20129)
npm install
npm run dev
```

Run the relevant tests before opening a pull request:

```bash
cd tests
npm install
npm test
```

Then commit, push your branch, and open a Pull Request against `master`:

```bash
git add .
git commit -m "Describe your change"
git push origin feature/your-feature
```

## Guidelines

- Follow the existing code style.
- Add or update tests for new features and bug fixes.
- Update documentation when behaviour changes.
- Keep commits atomic and descriptive.
- Do not commit secrets, API keys, or local configuration.

## Licence

By contributing, you agree that your contributions are licensed under the
project's [MIT License](LICENSE).
