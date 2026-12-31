const SearchInput = ({ id, value, onChange, placeholder = "Enter company name", className = "" }) => {
  return (
    <input
      id={id}
      type="text"
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      className={`search-input ${className}`}
      aria-label="Company name"
    />
  );
};

export default SearchInput;
